# 起動時の旧 system scheduler 清掃（#478 の限定範囲）

基準は fork `6a48ed83ffadea4afc383a4397d94c0556528cfd`、固定本家 `8e07cf085adf7009583d234a208e30436f020e26`。#703 の cleanCharts と既存 resyncCharts の通常登録を再利用し、全 HTTP/worker 子の通常接続で、既存5 scheduler登録の後に旧定義を清掃する。

本家 QueueService constructor の定義配列と清掃部分を literal 実行した観測を `source-observations.json` に保存した。9個の現行キーは、未移植handlerのキーも含めて保持する。判定はジョブ名ではなく scheduler.key で行う。system以外のqueue、通常の delayed job、終端履歴には清掃操作を行わない。BullMQ の scheduler 削除が対象定義の次回実行を削除する。

本家の非待機清掃を、新実装の既存 startup timeout / resource cleanup 境界へ接続するため、census と各 removal の完了を起動時に待つ。失敗を伝播して接続を閉じ、残るキーの清掃は開始しない。独自の永続状態やretryは追加しない。旧定義の清掃が完了した後の再起動は同じ結果になり、複数子の同時起動時に他の子が先に削除したキーは無害な削除済み結果となる。

最初に実PG/Redisの通常接続テストで `old-chart-key` が残る失敗を確認し、実装後に成功した。現行9キーをseedし、同時2通常接続・close・再接続で、別queueと通常delayed job、成功/失敗履歴を保持する。単体は本家観測のkey/nameの違い、census失敗、removal失敗、完了待機と通常起動失敗時のresource closeを確認する。既存 chart-clean process の `other-owner` 保持期待は今回の本家清掃対象になるため、既知 `tickCharts` 保持と旧 `other-owner` 削除の期待へ更新した。worker/HTTP起動、SIGTERM待機、再起動、clean/resyncの従来境界を再実行する。

再実行（専用 Compose project `chart-schedulers-478b`、PG `55578`、Redis `56678`）:

```sh
BACKEND_NEXT_TEST_DB_PORT=55578 BACKEND_NEXT_TEST_REDIS_PORT=56678 docker compose -p chart-schedulers-478b -f packages/backend-next/compose.test.yml up -d --wait postgres redis
node docs/superpowers/compatibility/chart-schedulers/source-probe.mjs --upstream /path/to/pinned-upstream
pnpm --filter backend-next... build
pnpm --filter backend-next typecheck
pnpm --filter backend-upstream sync:check
pnpm --filter backend-next test test/unit/job-queue/system-schedulers.test.ts test/unit/remote-emoji-resources.test.ts test/unit/composition/queue-workers.test.ts
BACKEND_NEXT_TEST_DB_PORT=55578 BACKEND_NEXT_TEST_REDIS_PORT=56678 pnpm --filter backend-next test:integration test/integration/system-schedulers.test.ts test/integration/chart-clean.test.ts test/integration/chart-resync.test.ts
BACKEND_NEXT_TEST_DB_PORT=55578 BACKEND_NEXT_TEST_REDIS_PORT=56678 pnpm --filter backend-next test:process test/processes/chart-clean.test.ts test/processes/chart-resync.test.ts
node --test scripts/chart-schedulers-contract.test.mjs scripts/chart-clean-contract.test.mjs
node scripts/check-shipping.mjs --base 6a48ed83ff
```

今回の測定は単体25件、実PG/Redis6件、実process5件、source9登録/1旧キー削除、build/typecheck/syncが成功した。PGの既存並行queryについて `pg@9.0` で廃止予定の DeprecationWarning がある。固定sourceのliteral部分と新実装の比較であり、本家full server/PGの比較ではない。新しいログと入力hashを `current-evidence.json` に保持し、既存 chart-clean 等の測定値は書き換えない。既存guardには `predecessor.json` の有限byte差分だけを登録する。

#478 は全12系列tickと停止下checkerを含む最終切替 #139 への引き継ぎを残す。現在のhandoff checkerはschedulerを切替blockerとして扱い続ける。#478/#200/#114の全体完了、他4種類の未移植handler、切替許可を示さない。CHANGELOG候補: backend-next の通常起動時に、固定本家で廃止された system scheduler 定義を清掃する。
