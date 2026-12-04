# 公開 stats と query cache（#480）

基点は develop `43876fca66`、固定本家は `misskey-dev/misskey@8e07cf085adf7009583d234a208e30436f020e26`、機械同期manifestも同じ本家SHAを指す。#274/#319 の通常 chart reader を使い、`api:stats` の実装・有限比較を追加する。親 #200/#114 と DB 残互換性 #567 は未完了のまま維持する。

## 契約と実現箇所

- `POST /api/stats` はゲスト可。notes → users の順で `hour, 1, null` を読み、local total と local+remote total を返す。現在の Note/User COUNT と day chart は使わない。空履歴は既存 reader のゼロ、古い履歴は同 reader の累積値補間を使う。
- reaction/instance の `count({ cache: 3600000 })` は chart 取得後に並列実行する。Drive使用量は保存量にかかわらず local/remote とも0。取得失敗は共通 INTERNAL_ERROR となり、ゼロや直接DB読取への縮退を追加しない。
- 固定 [stats meta](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/server/api/endpoints/stats.ts) に `allowGet`/`cacheSec` はない。固定 [ApiServerService](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/server/api/ApiServerService.ts#L60) の既定は GET405、`private, max-age=0, must-revalidate`。[ApiCallService](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/server/api/ApiCallService.ts#L214) のpublic cache条件にも入らない。DBのcount cache中もchartは毎回読む。
- 通常 `connectResources` から runtime DataSource に通常Redis設定を渡す。`!db.disableCache && NODE_ENV !== 'test'` のときだけ TypeORM の ioredis query cache を有効にし、prefixは `${redis.prefix}:query:`。migration用 `databaseOptions` にはcacheもdisableCacheも渡さず、schema/migrationは変更しない。
- 正常終了はTypeORMのdestroyでcache接続を解放する。cache接続直後、DataSourceがinitializedになる前の起動失敗にも既存pool cleanupとcache disconnectを接続した。

業務処理は `modules/stats/public.ts`、件数アダプタは `platform/database/public-stats.ts`、通常HTTPへの接続は `composition/public-stats-http.ts`。公開APIの型定義・旧backend・misskey-jsは変更しない。

## 比較の入力と限界

既存 [stats全バイトfixture](../../../../packages/backend-next/test/fixtures/database-options/stats.ts.txt) のSHA-256は `be92712b4bc18caf4571ec198d995fca330103aac7a0ae1d970e8923603210e1`。新しいhelperはhashを検査し、literal callbackとmetaをTypeScript transpileして実行する。既存の [固定DB factory helper](../../../../packages/backend-next/test/helpers/pinned-database-diagnostics.ts) はpostgres全バイトfixture（SHA-256 `c6879b6b23c5fb1e7518ff0eaa02397791470732389954648f42ab13c0eaaa74`）を使う。

単体比較はchart/countの明示doubleで応答・取得順・cache有効条件を比べる。実依存比較では本家literal callbackに実PGのreaction/instance repositoryと固定factoryのquery cacheを渡し、新実装の通常listening HTTPと比べる。本家側のchartは新実装readerを境界として渡すため、chart algorithmの独立再比較ではない。chartのsource比較は既存 [notes](../note-charts/README.md)・[users](../users-charts/README.md) の証跡を維持する。本家Nest/Fastify全体の起動、上流認証serviceの新規比較、診断本文の完全一致、独立workerの再測定を主張しない。

実依存testは空DB、保存済み古いhour/day履歴、chartと現在行の不一致、guest/authenticated/不正token、GET405、実Redisに保存された1時間相当TTL、保存後のcount鮮度差、cache期間中のchart更新、期限切れ後のcount更新、Redis WRONGTYPE、chart/reaction取得失敗と復帰、業務・chart・migration行の非更新、通常closeとcache接続直後の初期化失敗の解放を確認する。期限切れは既存キーのPEXPIREを短縮して実Redisで発生させる。1時間のwall-clock待機ではない。

## 検証

専用Composeは `backend-next-stats-480-dec4c`、PG59780/Redis57880。Node26.13.1 / pnpm12.9.1 / TypeORM1.1.1 / pg8.23.1 / Redis8 / PostgreSQL18。実行ログと入力hashは `results.json` に記録する。9本のログは内容を点検し、認証情報や利用者データを含まないことを確認して `logs/` へ全バイト同梱した。参照はrepo相対パスで、hashは元ログから変えていない。build・typecheck・近傍とcomposition単体363件/11 files・実依存18件/2 files（stats5＋既存diagnostics13）・sync・inventory・shippingはPASS。全単体・全processは今回実行していない。

root契約は対象database/inventory/射影21件とscheduler証跡guard4件を確認する。初期R1の全rootは別集計で1145 PASS / 既存1 SKIP / FAIL0（全1146件）。これは下記の停止修正前の測定であり、修正後の全root成功へ読み替えない。途中入力の全root実行は失敗/中断の記録として残し、最終全root結果には使わない。

```sh
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/public-stats.test.ts test/unit/config.test.ts test/unit/chart test/unit/database-options.test.ts
BACKEND_NEXT_TEST_DB_PORT=59780 BACKEND_NEXT_TEST_REDIS_PORT=57880 \
  pnpm --filter backend-next test:integration test/integration/public-stats.test.ts test/integration/database-diagnostics.test.ts
pnpm --filter backend-upstream sync:check
node scripts/backend-contract-inventory.mjs --check
node --test scripts/*contract*.test.mjs
node scripts/check-shipping.mjs --base 43876fca66
```

初回の実装前単体はmodule未実装で失敗。最初の実依存testはNote fixtureのvisibility不足とobserver接続名の誤指定で4件失敗し、fixtureのみを修正した。追加config testもport不足で2件失敗した。初期実装でretentionから流用したHTTP GET/public cache指定を独立レビューが検出し、固定meta/defaultと一致するPOST/GET405へ修正した。失敗ログを成功結果に読み替えない。旧receiptの再測定は行わず、共有入力の今回の有限差分はpredecessorとして元の固定入力へ射影する。

#567 のSQL診断内容差異・replica等の既存残責任、他chart producer・親#200の完成、本番切替はこのsliceの対象外。前回のcache未導入という記述は [#638時点の履歴](../database-options/diagnostics.md) として保持し、今回の通常利用者導入でその残条件を満たす。

Changelog候補: 公開stats APIをhour chartと1時間のreaction/instance件数キャッシュで提供する。

## CI #710: query cache の停止を既存runtimeへ接続する修正

初期実装を含む CI process job `145043248460` は、既存の `health.test.ts` のblackhole＋subscriber拒否ケースで `shutdown.failed` / exit1を返した（期待はexit0）。専用Composeでも同じ1件が再現した。builtの一時診断で ioredis の `Connection is closed.` を確認し、DataSourceへ渡すcache用Redis設定だけを外すと同じケースが通過した。flakyとして扱わず、新しいcache接続に起因する回帰として修正した。診断とcache無効化はbuiltだけで行い、最終buildで取り除いた。

TypeORM 1.1.1の `RedisQueryResultCache.disconnect` は `client.quit()` を待つ。proxyはQUITのOKを捨てる一方でserver側のsocket closeを伝えるため、そのcommandがrejectし、すべての受理済み処理が終わった後のcleanupを失敗にしていた。supported `cache.provider` に狭い `RuntimeQueryCache` subclassを渡し、connect・read/write・serialization・TTL・prefixを継承したまま、disconnectだけを既存runtimeのsocket解放に合わせた。HTTP/workerの受付停止とwork drainの後にDataSourceを破棄し、接続中の専用socketはdisconnectしてendを待つ。新しいQUIT応答への依存を終了段階へ持ち込まない。本家cacheの終了方法とは差があり、query結果の互換性と既存runtimeの停止契約を区別する。

独立レビューで、cache clientは本家同様にretryが有効である点も確認した。ioredis 5.11.1はreconnecting中のdisconnectでretry timerを消しても、閉じたsocketから二度目のendを通知しない。この状態では先にstatusを判定し、disconnectでtimerを取り消して完了する。接続済みのend待ちは維持する。実RedisのCLIENT KILL→15秒backoffで、最初のend待ち案が150ms後も未完了であることを再現し、修正後は2秒の余裕ある期限内にdestroy完了、retry timer取消、新しいend listener非残留、接続消失を確認した。期限timerはfinallyでclearし、destroy開始前のsetup/assertion失敗ではPGも解放する。

修正後はbuild・typecheck、近傍単体117件、通常health/supervisorのprocess15件、stats/diagnosticsの実依存19件、対象root25件、shippingがPASS。元のhealthテストの期待は変更していない。修正後の全unit・全process・全rootはローカルで再実行しておらず、PRのCIは別判定とする。`shutdown-results.json` に今回の入力・成功/失敗ログ、`root-results.json` に修正前R1の広域runを別に保存する。ログは内容を点検し、認証情報・利用者データが無いことを確認して全バイト同梱する。元の `results.json` と9本のR1ログは保持し、過去の成功を新しいruntimeの再測定に使わない。
