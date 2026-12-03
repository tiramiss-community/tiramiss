# 日次 clean (#514)

固定本家 `misskey-dev/misskey@8e07cf085adf7009583d234a208e30436f020e26` の `CleanProcessorService.process`、`ReversiService.cleanOutdatedGames`、`QueueService` の日次登録を対象にする。実装 revision は `0ca5594a6cd9bc309a58deea3621b5032a2b6883`、基点は develop `09b3872d9e`。#472 の設定・開始前対局を前提とし、対局本体 #474 は別担当。

## 通常入口と保存

通常 HTTP/worker 起動時に既存 `system` queue の `clean` scheduler を `0 0 * * *` / `immediately: false` で upsert する。別所有者の scheduler は削除しない。通常 worker が `clean` を処理し、HTTP 子だけでは worker を起動しない。ジョブは成功・失敗とも7日保持し、本家の空 payload と新規投入の `{ schemaVersion: 1 }` を受け入れる。未知形式は保存処理より前に拒否する。

| 集合 | 条件と更新 | ジョブの待機 |
| --- | --- | --- |
| IP履歴 | `createdAt < now - 90日` を削除 | 非待機 |
| アンテナ | 正の `deactivateAntennaThreshold` に対して `lastUsedAt < now - threshold` の `isActive = false` | 非待機 |
| RoleAssignment | 非nullかつ `expiresAt < now` を取得し、そのIDを削除 | 取得・削除とも待機 |
| Reversi | `id < gen(now - 10分)` かつ `isStarted = false` を削除 | 非待機 |

アンテナの未設定/nullは本家と同じ7日、0・負値は停止処理を無効にする。日付閾値の同値、無期限Role、開始済み対局は残す。ReversiのID閾値は時刻だけで比較せず、既存のID生成方式の文字列比較を維持する。実PGの厳密同値比較は決定的で順序保存するID生成doubleを両実装へ与え、通常worker/processでは実ID codecを使用する。

Role削除は本家同様に直接行い、unassignの通知・監査・cache無効化を追加しない。対局削除もDBのみで既存cacheを追加削除しない。#472の既存清掃と日次処理は `deleteOutdatedReversiGames` の同じQueryBuilder/Repository境界を共有する。

非待機の三処理はジョブ成功を待たせず、失敗を診断する。worker停止時はsystem workerの受付停止・進行中handler完了を待ってから開始済みの三処理をdrainし、DB接続を解放する。既存の全体停止期限は維持する。Roleの読取/削除失敗はジョブを失敗させ、後続Reversi清掃を開始しない。復旧後の明示retryを検証する。非待機処理の失敗を自動retry対象へ変えない。

## 比較と実測

[verification.json](verification.json) が実測入力hash、コマンド、ログを結ぶ。固定ソースは [manifest](../../../../packages/backend-next/test/fixtures/daily-cleanup/manifest.json) の全体bytes/hashからTypeScript ASTでliteral method/constructorを取り出す。本家Nest全体を起動した比較ではない。単体比較のDB/DI/logger/clockはdouble、結合比較のDBは実PostgreSQL、schedulerは実Redis/BullMQを両実装で使う。source constructorの他8 schedulerと旧scheduler掃除は範囲を限定するdoubleとする。

- 単体89件: 本家/新実装の非待機・Role待機順、無効閾値、空集合、各背景失敗、Role失敗、payload形式、設定と近傍remote cleanup。
- 実PG/Redis48件: 四集合の厳密閾値・無期限・開始済み保護、正/0/負の閾値と再実行、literal constructorからのscheduler比較、通常workerの実schedulerジョブ・legacy/versioned payload・Role DB失敗と明示retry。既存remote cleanup28件とReversi setup16件を含む。
- process3件: 通常workerでIP削除・アンテナ更新・対局削除を順に実PG advisory lockで停止し、ジョブが先に完了すること、SIGTERM後も接続を保持し、lock解放後の保存・正常終了を確認。

再実行には `packages/backend-next/compose.test.yml` の隔離PostgreSQL/Redisを使う。今回の所有環境はCompose `tiramiss-514`、PG `55454`、Redis `56394`。テストは個別DB/Redis prefixを作り後始末する。

```sh
pnpm --filter backend-next test test/unit/maintenance/daily-cleanup.test.ts test/unit/maintenance/clean-remote-notes.test.ts test/unit/config.test.ts
BACKEND_NEXT_TEST_DB_PORT=55454 BACKEND_NEXT_TEST_REDIS_PORT=56394 pnpm --filter backend-next test:integration test/integration/daily-cleanup.test.ts test/integration/remote-note-cleanup.test.ts test/integration/reversi-setup.test.ts
BACKEND_NEXT_TEST_DB_PORT=55454 BACKEND_NEXT_TEST_REDIS_PORT=56394 pnpm --filter backend-next test:process test/processes/daily-cleanup.test.ts
```

## 限界と残る担当

chart清掃・remote清掃・Reversi対局本体・他system handlerは本Issueの成果へ含めない。#199/#114や本番切替#139の完了ではない。9 scheduler全体や`system`残payloadの切替適否は引き続き既存担当へ残す。`schemaVersion`、背景失敗の診断と停止時drainは新runtimeの既存運用へ接続する差異であり、通常の更新対象と待機順を変えない。

[predecessor.json](predecessor.json) は今回の共有入力変更だけを可逆に記録し、以前の比較receiptのbytes/hashを保持する。過去の実測を最新実装の測定へ付け替えない。

## CI後のworker組み立てテスト追補

最初のCIは既存のworker登録順を固定した2テストだけが失敗した（6,466成功・1skip）。通常workerの処理は変更せず、登録名とqueueの集合で確認するようにし、systemの正常close後だけdaily drainを待つ単体検証を追加した。[追補の入力と実測](composition-followup.json) にworker組み立て・startup・dailyの45成功とtypecheckを保存する。元の89/48/3件のreceiptは維持する。

次のCIではpartial-startupの固定3queue期待値が、追加されたsystem workerの正常closeを余分と判定した（他180件成功）。fixtureで実際に作成したworkerを観測し、作成集合とclose集合が一致することへ修正した。製品runtimeを変えず、[実process21件の追補](process-followup.json) で通常のstartup failure・runtime failure・停止とdaily drainを再検証した。
