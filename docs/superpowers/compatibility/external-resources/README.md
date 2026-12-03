# 外部リソース・RSS取得 API（#562）

固定本家 `misskey-dev/misskey@8e07cf085adf7009583d234a208e30436f020e26` の `fetch-external-resources` / `fetch-rss` を、backend-next の通常 HTTP composition へ接続する。親 #196 / 全体 #114 の他機能は未完了。

## 契約と境界

- 外部リソースは native credential 必須（secure）、凍結拒否、ユーザーの Role rateLimitFactor を使う毎時50件の制限、JSON取得、CRLF→LF後のSHA-512比較を行う。返す data の改行は変更しない。
- 本家の schema 判定は `!data || !type` であり厳密な型検証ではない。空値は `EXT_RESOURCE_RETURNED_INVALID_SCHEMA`、truthyな非文字列 type はそのまま返り、null応答・非文字列data・通信/JSON解析失敗は内部エラーになる。この境界を変更しない。
- RSSは匿名GET/POST、匿名GETの180秒cache header、毎分300件のユーザー/IP制限。URLは最大8192文字、http/httpsのみ、userinfo拒否、fragment除去と標準URL正規化。同じ正規化URLの同時要求は1実行を共有し、異なる実行は32件まで。結果をプロセス内にcacheしない。
- RSSの取得は5秒・1MiB、Accept `application/rss+xml, */*`。最終URLのprotocolを確認し、rss-parser 3.13.0を `xml2js.async:true` で実行する。通信・本文取得・解析失敗を詳細なしの422へ変換し、成功/失敗時とも実行枠を解放する。
- 既存 OutboundHttp のagent、private address判定、redirect、proxy設定、User-Agentを利用する。外向きHTTPの別実装・DB保存・ジョブは追加しない。

## 固定本家比較

`source-probe.mjs` は固定Git objectのASTからendpoint callbackとRSSのprivate methodを抽出して実行する。`corpus.json` の入力と実ソースのSHA-256を `observations.json` に結ぶ。実HTTP/Nest/DBは起動せず、HttpRequestServiceだけをdouble化する。Parserは本家と同じ3.13.0の実装を使う。

20件の外部JSON/URL/解析/失敗後回復とApiCallServiceのsecure→quota→suspensionの4観測に加え、normalized URL共有・32件上限・同じURLの共有優先・timeout/sizeオプション・解放後のactive/pending=0を記録する。backend-next単体テストは記録された結果と直接比較し、共有/上限/回復も別途検証する。

```sh
node docs/superpowers/compatibility/external-resources/source-probe.mjs --check
pnpm --filter backend-next test test/unit/external-resources.test.ts test/unit/external-resources-network.test.ts test/unit/external-resources-composition.test.ts test/unit/composition/http-app.test.ts
pnpm --filter backend-upstream sync:check
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
node scripts/check-shipping.mjs --base 97dcecd005
```

2026-12-03の検証: 近傍4ファイル70件成功。うちネットワーク9件は実node:http serverと通常のOutboundHttpでredirect/Accept/User-Agent・JSON/hash・RSS1MiB超過・JSON256KiB超過・本文5秒timeout・通信切断/HTTP失敗/解析失敗後の通常要求を確認した。試験用127.0.0.1の許可はfixtureに限定し、既定private address拒否も実agentで確認する。

通常 `createBackendHttpApp` の実mountをunit fixtureで通す。compositionのRole facts/token認証/rate storeはdouble化し、ユーザーfactor・別window・匿名IP・設定無効・429/Retry-Afterを検証する。外部リソースは本家のsecure→quota→suspension順に従い、凍結native+quota枯渇時には429が先となる。材料は要求ごとに1回取得する。既存認証/Role/Redis基盤を使うが、本sliceでは実DB/Redis認証の再測定や本家full API serverとのwire比較を主張しない。RSS/JSON取得にDB書込はない。

## 実装

`modules/external-resources/public.ts` が取得と変換のUseCaseを所有し、`http/external-resources-api.ts` が公開エラーへ変換する。`composition/external-resources-http.ts` が認証・Role・Redis制限・既存HTTP clientを組み立て、`composition/http-app.ts` から登録する。旧backendソースやビルド成果物へのruntime依存はない。

`compatibility-predecessor.json` とsealed companion descriptorは、7つの共有入力（HTTP composition/test、package/lock、inventory 3ファイル）の今回の変更だけを固定基点 `97dcecd0053a46975fb0447f988b8fa972022f1b` へ戻す。専用contract 9件は元bytesへの一致と未記録driftの拒否を確認する。古い測定値を新しい実装へ付け替える記録ではない。

台帳は対象API 2行だけを検証根拠ありへ進める。関連監査に外部取得専用行はなく、既存ユーザーフィード・previewや広いClientServer/ServerServiceのstatusは維持する。ユーザーfeedの配信やSSR、#196/#114全体の完成ではない。
