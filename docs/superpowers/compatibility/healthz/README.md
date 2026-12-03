# healthz (#576)

固定本家は `misskey-dev/misskey@8e07cf085adf7009583d234a208e30436f020e26`。
`packages/backend/src/server/HealthServerService.ts:42` の handler と `GlobalModule.ts:38–52` の provider 選択を参照する。

`test/fixtures/health/HealthServerService.ts.txt` は固定 Git object の全 bytes を保存した snapshot（SHA-256 `6c9b7fc038ba1f07fa5be02d055b47f124d7bd01c68e81c6450f3f7c4b7fcb02`）。`test/unit/http/health.test.ts` は hash を検査し、唯一の TypeScript 型引数 `Promise<void>` を除去して literal handler を Fastify 5 へ登録する。ready・7依存それぞれの失敗・成功の9観測、prefix `/healthz` の末尾slash有無2観測を新HTTPと比較する。依存は明示doubleで、本家のfull Nest/PG/Redis起動比較ではない。

## 実装

通常の `createBackendHttpApp` に GET/HEAD `/healthz`・`/healthz/` を接続した。readyかつDB、base Redis、pub/sub双方、timeline Redis、reaction Redis、選択済みMeilisearchが正常なら200、未readyまたは一つでも失敗すれば503。本文は空、Cache-Controlはno-store。未選択のMeilisearchとjobQueue Redisの独立probeは本家同様に対象外。

`platform/health.ts` は既存の実接続へquery/pingを実行する。subscriberは共有 `internal-events` の購読中の接続をpingし、別のprobe専用接続で代用しない。Meilisearchは `fulltextSearch.provider === 'meilisearch'` のときだけSDK healthを実行する。秘密・host・例外本文を応答に含めない。

readyはHTTP/WSの組立完了後に上がり、終了開始時に下がる。依存の失敗は本家のPromise.all同様に即座に503へ変換し、失敗応答後に残るPINGはpassiveなreadであり、resource解放をその完了待ちで妨げない。未readyも未完了probeを待たない。通常の期限付き終了方針を維持する。

Fastifyのclose時にはhandlerへ到達しないframeworkの503/接続拒否があり得る。新実装は既存のHono listenerのdrain境界を維持し、受理済みprobeは完了を待ってreadyを再確認する。drain中の既存接続からのhealthリクエストは空503/no-store、新規接続は拒否される。Fastifyの汎用shutdownエラーJSONの再現はしない。これはhealthの200を終了開始後に残さないためのadapter境界であり、CLI pingの意味や可用性保証を変えない。

subscriber喪失の注入で、既に閉じたsocketの再接続待ち中に `internal-events.close` が二度目のendを待つ既存停止問題を再現した。close/reconnecting/waitの接続はretryを取り消して解放し、実HTTP子の喪失後SIGTERM試験へ接続した。

## 検証

repo root、Node26.13.1 / pnpm12.9.1。専用Compose project `backend-next-health576`、PG59432・Redis59379・pubsub59380・Meili59779。共有のユーザー環境は使用しない。

- `pnpm --filter backend-next... build` と `pnpm --filter backend-next typecheck`。
- 近傍単体: health adapter、固定source HTTP、通常HTTP composition、HTTP drain、共有internal eventsとconsumer/source projections。
- 実依存HTTP `test/integration/health.test.ts`: 11件。全正常・未ready・実DB破棄・base/timeline/reaction切断、ACLで再認証を止めた上でpubとsubを別々にCLIENT KILL。用途別の失敗時もbase RedisのPONGを確認する。provider未指定/SQL/Meiliそれぞれで実Meiliと到達不能Meiliを比較する。
- built process `test/processes/health.test.ts`: 通常HTTPとSupervisorの200/空本文/no-store・SIGTERM終了、subscriber喪失の503から通常SIGTERM終了。既存children process試験も実行する。
- 共通shippingは変更ファイルlint・SPDX・locale safety、inventoryの生成/整合を検査する。

2026-12-03の実測は近傍単体56件/7 files、実依存HTTP11件、built health process5件がPASS。既存children process13件も別実行でPASS。build/typecheckとshipping（変更16 TS filesのlint・SPDX・locale safety）はPASS。初回の欠けた通常経路は404で失敗し、追加後に成功した。途中のsource型除去・Hono経路overload・試験YAMLのpassword/pass不一致・chunk framingの試験修正は上記最終成功へ置き換えた。性能・応答時間上限・full upstream server・本番切替は証明しない。#138/#139/#114、容量監視、CLI ping、他機能の未移植はそのまま残る。

## 無応答peerと終了期限（Webレビュー追補）

固定本家の`GlobalModule.ts:55–98`はRedisOptionsをそのまま渡し、`config.ts:372–380`もcommand/socket timeoutの既定値を足さない。HealthServerServiceは拒否されたprobeで503となるが、接続を保ったままPONGが来ず全probeが未拒否の場合はHTTPも未完了となる。literal upstream handlerのpendingケースを追加し、この範囲を確認した。新しいglobal Redis SLAは導入しない。

実TCP proxyでbase Redisの応答だけを止めるbuilt試験を追加した。通常Supervisorは`shutdownTimeoutMs: 1000`で残る子をSIGKILLしexit1となり、gracefulなexit0は保証しない。これは既存のSupervisor停止契約であり、probe自体の応答上限とは区別する。一方、base PINGが無応答でもsubscriberが拒否すればhealthは繰り返し空503/no-storeを返し、その後の通常HTTP子はSIGTERMでexit0となった。新設した`pending/allSettled`解放barrierを撤去し、応答済みのpassive probeだけを理由に接続解放を止めない。実測5 process testsのうち2件がこの無応答peerの試験である。
