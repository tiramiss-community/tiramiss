# Retention 日次集計・閲覧 (#479)

固定本家 `misskey-dev/misskey@8e07cf085adf7009583d234a208e30436f020e26` の `AggregateRetentionProcessorService.process`、`retention` endpoint、`QueueService` の scheduler を対象にする。実装 revision は `7576762ad82553f40f99c950d74d9f1fd08efec5`、基点は develop `6a8fba2ff8`。[verification.json](verification.json) が変更入力のhashと実測件数を記録する。chart 系列完成と過去活動の復元を先行条件にしない。

## 通常入口と保存

`GET` / `POST /api/retention` は公開 API。保存済み最新 ID 順30行を `createdAt` ISO文字列・`users`・`data` に変換し、cohort の利用者IDを公開しない。匿名 GET は `Cache-Control: public, max-age=3600`。POST、認証済み GET、認証失敗は既存共通 middleware の private header を維持する。認証は共通 gate を使用し、公開 API なので有効な凍結利用者も拒否しない。

通常 HTTP/worker 起動時に `system` queue の `aggregateRetention` を `0 0 * * *` / `immediately: false` で upsert する。成功・失敗とも7日保持。本家の空 payload `{}` と新規 scheduler の `{ schemaVersion: 1 }` を受け入れ、それ以外は保存前に拒否する。複数子の登録・再起動でも同名 scheduler は1件。

| 集合 | 固定本家と同じ条件 |
| --- | --- |
| 過去 cohort | `createdAt > now - 31日` |
| 当日 cohort | `host IS NULL`、`id > gen(now - 24時間)` |
| 活動利用者 | `host IS NULL`、`lastActiveDate > now - 24時間` |
| 保存 | プロセスのローカル年月日をゼロ埋めなしで `dateKey` にする。当日 cohort を先に INSERT、既存 cohort の利用者IDと活動利用者の共通数を `data[dateKey]` に保存 |

日付閾値はすべて厳密な大なり。ID閾値は時刻だけに変換せず既存 ID codec の文字列比較を維持する。実PGで厳密な同値を比較する試験では、両実装へ順序保存する決定的 ID generator を与える。通常worker/processは実 ID codecを使用する。

当日行の一意違反は成功で終了し、活動読取・過去更新を開始しない。INSERT前の失敗はジョブを失敗させる。INSERT後に活動読取が失敗しても当日行は残り、同日retryは重複で終了する。本家にない修復保証を追加しない。

過去行の更新は本家同様に非待機で、後段の失敗をジョブretryへ変えない。新実装では失敗を診断し、worker停止時はsystem workerが閉じてから開始済み更新を待つ。同じsystem queueを所有する日次cleanの待機も完了するまで接続を解放しない。通常の停止期限を維持する。

## 比較と検証

固定ソースは [manifest](../../../../packages/backend-next/test/fixtures/retention/manifest.json) の全体bytesとSHA-256を検査し、TypeScript ASTからliteral method/constructorを実行する。本家Nest全体の起動比較ではない。processor/endpointは実PG Repository、clock/logger/IDは明示double。schedulerは対象以外のschedulerと古いschedulerの清掃をdoubleにし、対象schedulerだけを実Redisへ登録する。

- `test/unit/retention.test.ts`: 6件。日付/閾値・複製せず履歴merge・重複/INSERT失敗・非待機更新の失敗とdrain・UTC/Asia Tokyo・INSERT後失敗と同日retry。
- `test/integration/retention.test.ts`: 4件。固定processorのPG集合/全保存値/再実行とendpoint投影、最新30件の通常HTTP/匿名cache/POST/有効凍結native token/無効token、固定scheduler template/重複起動/旧payload/未知version/失敗retry/worker再開、同日cohortの並行INSERT。
- `test/processes/retention.test.ts`: 1件。実worker子のAsia/Tokyo日付、ジョブ完了後の過去UPDATEを実PG lockで保留してSIGTERMの待機、停止後投入の旧payloadを再起動で実行、scheduler1件。
- `test/integration/migrations.test.ts`: 6件。同期Entityを含むmigration履歴とschema差分0、新migration不要。
- `backend-upstream` sync検査と同期テスト5件、両packageのbuild/typecheck、近傍queue定義・worker composition・日次clean unitを実行する。

専用Compose `backend-next-retention-479`、PG `55479` / Redis `56479` を使用した。再実行例（package root）:

```sh
./node_modules/.bin/vitest run --config vitest.config.ts test/unit/retention.test.ts test/unit/job-queue/business-jobs.test.ts test/unit/composition/queue-workers.test.ts test/unit/maintenance/daily-cleanup.test.ts
BACKEND_NEXT_TEST_DB_PORT=55479 BACKEND_NEXT_TEST_REDIS_PORT=56479 ./node_modules/.bin/vitest run --config vitest.integration.config.ts test/integration/retention.test.ts test/integration/migrations.test.ts
BACKEND_NEXT_TEST_DB_PORT=55479 BACKEND_NEXT_TEST_REDIS_PORT=56479 ./node_modules/.bin/vitest run --config vitest.process.config.ts test/processes/retention.test.ts
```

初回HTTP試験のPOST cache期待値は既存middlewareのprivate headerへ修正した。近傍worker composition試験は追加handlerのdouble/登録件数を更新した。pgの同一client並行queryに関する既存deprecation warningは観測するが、テスト失敗ではない。全chart、親 #200/#114、本番切替、過去期間の復元、途中失敗の完全修復は完了扱いしない。

## #688 CI followup

初回 checks の全unit実行は6,752成功・2失敗・1skip。新しいEntityを追加した後のmetadata期待件数54と、通常HTTPの固定route一覧に残った旧期待値が原因だった。件数を55へ更新し、retention EntityのdateKey一意index・利用者ID配列・data JSONBを明示検査する。route一覧へ通常のretentionを追加する。業務runtimeは変更しない。

[ci-followup.json](ci-followup.json) に修正入力と対象unit23件・近傍root42件の成功を残す。二つの既存test入力の正確な差分をretentionの有限predecessorへ追加し、旧package-imports・Page・Registry・invite・日次clean証跡は元の入力へ戻して検証する。履歴の測定件数やraw receiptを書き換えない。

初回 integration の3,419成功・1失敗・2skipでは、remote-note-cleanupの通常scheduler一覧が旧3件だけを期待していた。全scheduler一覧のassertionを検索し、この1件へaggregateRetentionを追加した。他のscheduler試験は対象名のfilter/findを使用しており変更不要。実PG/Redisのremote-note-cleanup全28件、retention/remote-note-cleanup/日次cleanのroot14件が成功した。変更した既存integration入力も有限predecessorへ接続する。

## 停止試験の同期 (#688 review)

固定150ms待機を廃止し、SIGTERM前に実system worker登録1件を確認し、SIGTERM後に`queue.getWorkers()`が0件となるまで5秒の期限で待つ。workerの停止到達後も子は生存し、実PG UPDATEはadvisory lock待ち・既存dataは未更新であることを確認してからunlockする。製品API・runtime・通常ログは変更しない。

別の単体barrierでは未解決のretention.idleを保持し、system worker終了後にstopが待つことを確認する。worker compositionからretention.idle呼出を一時除去したmutationは、barrierへの未到達として失敗した。実sourceを復元済み。native process1件・worker composition20件が成功。[shutdown-followup.json](shutdown-followup.json) に新しい入力を、[shutdown-predecessor.json](shutdown-predecessor.json) に変更2ファイルの正確な旧入力を保存し、元の測定receiptは維持する。
