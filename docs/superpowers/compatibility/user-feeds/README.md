# User feed 比較（#553）

固定本家 `8e07cf085adf7009583d234a208e30436f020e26` と、通常 Hono composition の GET/HEAD `/@:user.atom`・`/@:user.rss`・`/@:user.json` を比較した。基準 fork は `b489f358a065218a8dc443fbce2f9030d1363337`。本家と同版の feed 6.0.0 を使い、MFM・公開画像 URL・identicon・ID 時刻解析は既存の狭い公開契約を再利用する。新しい保存領域・migration・query cache は追加しない。

## R2: 障害境界と取得計画の修正

PR #673 の Web review で、R1の比較用サーバーが本家の `setErrorHandler` を抽出せず、Fastify既定JSONを障害応答の正解にしていたと判明した。**R1の71 PASSという実行履歴は保持するが、そのうち5件の障害比較を本家互換の根拠としては使わない。** [R2 receipt](error-handler-results.json) がその障害契約と以前の「投稿ごとのDrive読取」の記述を置き換える。

R2は固定 `setErrorHandler`・`ErrorPage`・`HtmlTemplateService.replyHtml` と実 Kitajs 4.2.13 を参照サーバーへ接続し、DB障害時のHTML500・`Cache-Control: max-age=10, must-revalidate` を3形式のGET/HEADで比較した。本文は生成したERROR IDだけを正規化する。runtimeの狭いHTML変換も同じ静的markupを返し、code/idのescapeを比較する。既存の構造化loggerへ同じIDを渡すが、本家logger全体の出力比較は含まない。

添付ファイルは、20件取得後の非表示除外を済ませた投稿からIDを集め、一度のRepository読取で取得する。投稿ごとのfileIdsで絞って最初のimageを選び、入力配列による新たな並び替えはしない。複数image・存在しないfileを含む実PGの本家選択と一致し、ページ全体のDrive読取が1回であることを確認した。R1の逐次読取方式は履歴で、現在の実装の説明ではない。

R2は固定入力の開始前後hash一致で **実PG/HTTP72 PASS・単体/composition25 PASS**。最初は修正したsource境界により5件が期待どおり失敗し、取得計画の回帰試験も2回の読取を検出して失敗した。修正後の測定と区別してログを保持する。

## 検証した契約

- username の大小文字、先頭 `@`、空 host、remote host、明示 local host、percent encoding。host は本家同様、明示した local host を null に書き換えない。
- 停止・サインイン要求・不存在は空404。visitor visibility の all/local/none と local/remote の組み合わせ。
- public/home、renoteId=null の ID 降順20件を先に取得し、両方の日時非公開条件で除外する。返信は含み、引用・通常renote・followers/specifiedは除外する。時刻除外後の補充はしない。
- author・公開可否に応じた count・説明・空の名前/CW/text・MFM・remote mention・日時・リンク・空結果・3 Content-Type・画像の外部proxy/ローカルfiles/direct URL・system account のアイコン。
- 実 PostgreSQL の user/user_profile/note/drive_file を一時的に不可視にした500と、profile欠落。成功した空フィードへ変換しない。
- feed は既存の汎用 actor route より先に登録し、Accept が AP/HTML でもフィードを返す。Hono の埋め込み parameter は対応していないため、単一 component を明示する regex を使う。100文字超414・不正percent/UTF-8の400を比較し、`/@Alice/extra.json` 等は通常の未一致ルートのままにする。

`FeedFacts` は Entity を含まない取得済み材料で、本文変換中に DB を読まない。Drive は非表示除外後の必要なIDをまとめて読み、取得した材料から各投稿の画像を決める。

## 入力と結果

[results.json](results.json) は固定入力の hash と実ログ hash を保持する。R1の履歴は、専用 PG/Redis と listening HTTP の71 PASS、近傍単体・composition の21 PASSで、障害比較の限界は上のR2節に従う。現在の互換性の根拠はR2の72/25件を使う。実測開始前後の入力 hash は一致した。build・typecheck・同期確認・quiet lint・SPDX・locale safety も成功した。初回のルート不一致と登録順の失敗、テスト用 Meta の初期化漏れは、それぞれ別の `/tmp/user-feeds-553-integration-r1.log`～`r3.log` に残し、成功結果に読み替えない。最終 edge 追加前には既存 actor 2ファイルを含む283件も成功したが、今回の固定入力に対する71件の receipt とは区別する。

比較は [固定 source fixture と manifest](../../../../packages/backend-next/test/fixtures/user-feeds/manifest.json) から、FeedService.packFeed、getFeed と3 callback、MFM/URL/identicon/日時 helper、R2ではErrorPage・replyHtml・setErrorHandlerの literal code を取り出す。本家側も実 TypeORM Repository・feed 6.0.0・Fastify 5.12.5・listening HTTP を使う。外部bindingは config・Meta snapshot・Nest composition相当のrepository注入。本家 Nest application 全体を起動した比較ではない。fixture の日時は aidx で、runtime の他 ID 設定には既存 codec を使う。

[predecessor.json](predecessor.json) と既存の `parallel-inputs` descriptor は、依存追加・通常登録・composition期待経路の4入力の正確な追加だけを元の hash へ結ぶ。歴史的receiptを更新せず、未知の追加は既存guardへ渡す。[inventory-predecessor.json](inventory-predecessor.json) は4つの対応表入力についても基準 b489 の正確な差分だけを登録し、並行PRの組合せで過去の対応表検証へ接続する。過去の対応表receiptは更新しない。R2の[shared component](review-component.json)と[inventory hop](review-inventory-predecessor.json)は、新しいHTML比較用依存と対応表の正確な差分をb489/R1へ結ぶ。フィード自身の履歴検査は、まず記録済みのR2 componentを選んで並行PRを取り除き、その後に古い固定入力へ戻す。未知のbyte変更を許容する正規化は追加しない。今回のフィード経路以外の共通HTTPヘッダ・未一致エラー本文は #563 の責任で、Hono の既存404本文と本家Fastifyの汎用404本文の同一性は主張しない。

#553 の有限なフィード契約を扱い、親 #196/#114 全体、HTML/SPA/SSR、外部RSS取得、配布・本番切替の完成を意味しない。

```sh
export PATH=/tmp/node-v26.4.0-linux-x64/bin:$PATH
pnpm install --frozen-lockfile --filter backend-next...
BACKEND_NEXT_TEST_DB_PORT=59432 BACKEND_NEXT_TEST_REDIS_PORT=59379 \
  docker compose -p backend-next-user-feeds-553 -f packages/backend-next/compose.test.yml up -d --wait postgres redis
pnpm --filter backend-upstream build
pnpm --filter backend-next build
pnpm --filter backend-next typecheck
pnpm --filter backend-upstream sync:check
pnpm --filter backend-next test test/unit/user-feeds.test.ts test/unit/composition/http-app.test.ts
BACKEND_NEXT_TEST_DB_PORT=59432 BACKEND_NEXT_TEST_REDIS_PORT=59379 \
  pnpm --filter backend-next test:integration test/integration/user-feeds.test.ts
node --test scripts/user-feeds-contract.test.mjs scripts/promo-probe-output-contract.test.mjs
node scripts/check-shipping.mjs --base b489f358a065218a8dc443fbce2f9030d1363337
BACKEND_NEXT_TEST_DB_PORT=59432 BACKEND_NEXT_TEST_REDIS_PORT=59379 \
  docker compose -p backend-next-user-feeds-553 -f packages/backend-next/compose.test.yml down
```

Changelog候補: ユーザーの公開投稿を Atom・RSS・JSON Feed で配信できるようにする。
