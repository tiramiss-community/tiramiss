# 期限ミュート解除の通常 worker と5分 scheduler（#513）

固定本家 `misskey-dev/misskey@8e07cf085adf7009583d234a208e30436f020e26` の `CheckExpiredMutingsProcessorService.process` を、#417/#504 の保存・cache契約へ接続する。ユーザーミュート→チャンネルミュートの順序、各取得時点より厳密に過去の行だけの削除、null・同値・未来の保持、renote mute を対象にしないことを維持する。新しい transaction・自動 retry・永続状態は追加しない。

`connectResources` は通常起動で `checkExpiredMutings` の `*/5 * * * *` scheduler を登録する。同じキーへの登録で二重化せず、本家と同じ7日保持・即時実行なしを使う。旧 `{}` と現行 `{schemaVersion:1}` の payload を受理し、他の未移植 system job は未対応のまま失敗する。停止下引継ぎ checker の system queue 全体の拒否条件は維持する。

## 固定入力と比較境界

- [processor全バイトfixture](../../../../packages/backend-next/test/fixtures/expired-mutings/processor.ts.txt)、SHA-256 `639d06459fc72bd0b6831c90cda328749345d313e9fbc92166a37ae7ede47c94`。
- `QueueService.ts` は既存の [固定全バイトfixture](../../../../packages/backend-next/test/fixtures/retention/queue.ts.txt)、SHA-256 `abf3324184849ca3d1dbcd27004535eb42a835f36fd54d8b6b5a47d41d0b2333` を再利用する。
- [source helper](../../../../packages/backend-next/test/helpers/expired-mutings-source.ts) が両hashを検査し、TypeScript ASTから literal processor と scheduler constructor を実行する。UserMutingService / ChannelMutingService は #417/#504 の固定fixture・既存helperを実行する。実 TypeORM と同期済Entity、専用PG、固定時計を渡す。NestJS・本家 full server・本家 logger は起動しない。schedulerだけは実BullMQ/Redisを使い、現行と名前・周期・保持を比較する。

通常 worker は既存 `userMuting.eraseExpired` → `channelMuting.eraseExpired` を呼ぶ。DBの読取/削除失敗を投げ、前の削除が済んだ場合も戻さない。片方ずつのDELETE障害を実PG triggerで注入し、失敗jobを保持して手動retryすると残った期限行だけが消える。schedulerの既定attemptsは本家同様に追加しない。

cache refresh は本家同様に非待機である。cache専用Redis接続を切断した実workerの試験で、削除済みjobは成功し、二種類の失敗が既存診断へ渡ることを確認する。source側はrefresh境界へ同じ切断Redisを渡し、harnessが非待機Promiseの拒否を収集する。sourceの未処理拒否によるprocess寿命の比較ではない。再実行時に期限行が残っていなければrefreshされず、古いcacheの完全修復は保証しない。既存のcold cache・再登録競合・replica遅延の制約は #417/#504 と UF-030–032 / UF-036–037 のまま。

通常worker停止は受理済みhandler完了後に、両mute runtimeの非待機作業もdrainして接続を解放する。単体で両cache待機を個別に止めて確認し、実workerのSIGTERMではユーザー/チャンネルDELETEを実PG advisory lockで止め、解除前に終了しないこと、解除後の保存結果・exit0・再起動時の旧payloadと一意schedulerを検証する。

## 検証

Node 24.17.0 / pnpm lockfile固定 / PostgreSQL18・Redis8。専用 Compose `backend-next-expiry513`、公開ポート55432/56379を使用する。依存は同じlockfileの隔離済treeから実コピーし、backend-upstream / misskey-reversi / backend-next の成果物をこのcheckoutでビルドした。Node26実行の初回はコピーしたre2のABI137と不一致で、試験前に失敗したため指定範囲内のNode24へ合わせた。

実行結果と入力hashは [receipt](results.json)、生ログは [logs](logs) に保存する。初回unit登録試験はhandler数が9のままで失敗し、その後10で成功した。途中のcache試験では存在しない `resources.internalEvents` をテスト用に参照して失敗し、cache単独のevent登録doubleへ直した。型検査でrefresh callbackの戻り値をvoidへ揃えた。これらを成功件数へ加えない。pgの同時query deprecation warningは既存の比較先にも出る。

```sh
# repo指定NodeをPATHへ設定し、独立した依存treeで実行する。
docker compose -p backend-next-expiry513 -f packages/backend-next/compose.test.yml up -d --wait postgres redis
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-upstream sync:check
pnpm --filter backend-next test test/unit/composition/queue-workers.test.ts test/unit/job-queue/expired-mutings.test.ts test/unit/user-mute.test.ts test/unit/channel-mute.test.ts test/unit/user-mute-cache.test.ts
pnpm --filter backend-next test:integration test/integration/expired-mutings.test.ts test/integration/user-mute.test.ts test/integration/channel-mute.test.ts
pnpm --filter backend-next test:process test/processes/expired-mutings.test.ts
node --test --test-concurrency=2 scripts/expired-mutings-contract.test.mjs scripts/retention-contract.test.mjs scripts/daily-cleanup-contract.test.mjs scripts/backend-contract-inventory.test.mjs
node scripts/check-shipping.mjs --base e90b6455e470f1dcbc750f9f6e5df8ca1d377752
docker compose -p backend-next-expiry513 -f packages/backend-next/compose.test.yml down
```

共有配線・既存workerテストの変更は [有限predecessor](wiring-predecessor.json) で元の測定入力へ対応させる。receiptの入力照合でも既存の有限projectionを使い、並行PRの同期済Entity入力を記録済みの測定hashへ復元する。未知の変更は拒否し、生ログは元のhashと直接照合する。過去の実測値・receiptを書き換えたり、今回の部分試験を全本家server・全worker・全バックエンドの互換性に読み替えたりしない。#199/#526/#139/#114、他system handler・正式な移植順は未完了のまま。

Changelog候補: ユーザー・チャンネルの期限ミュートを5分ごとの通常workerで解除する。

## CIの起動fixture修正（696f6ce後）

初回CIの単体検証で `worker-startup.test.ts` の4件が失敗した。既存の `createRuntime` doubleに system終了時に必要な `userMuting` / `channelMuting` がなく、`idle` 参照で失敗することをローカルでも4 FAIL / 7 PASSで再現した。doubleへ両runtimeの狭い契約だけを追加し、製品コードは変更しない。修正後は近傍40件、全単体 **7,794 PASS / 既存1 SKIP（264 files）**、比較記録39件、型検査が成功した。[別receipt・生ログ](ci-validation.json)に失敗と成功を分けて保存する。従来の測定値を書き換えず、変更した起動fixtureは[別の有限predecessor](startup-predecessor.json)で旧入力へ対応させる。

## CIのscheduler一覧期待値修正（e9dae478後）

続く全結合CIは **1 FAIL / 3,985 PASS / 2 SKIP** で、唯一の失敗は既存 `remote-note-cleanup.test.ts` の一覧が追加済み `checkExpiredMutings` を含まないことだった。ローカルでも該当試験を再現し、期待する完全な一覧にこの1名だけを追加した。統合・process・acceptanceのscheduler一覧/件数検査を検索し、他の固定一覧は変更不要と確認した。修正後の清掃・期限解除・scheduler実PG/Redis試験 **35 PASS** と近傍contractが成功した。[失敗・成功・検索範囲の別receipt](scheduler-ci-validation.json)と[有限predecessor](scheduler-predecessor.json)を残し、製品コードと以前の測定値は変更しない。
