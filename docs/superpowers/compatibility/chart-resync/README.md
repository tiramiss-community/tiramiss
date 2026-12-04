# 通常 system worker の chart resync（#477 / #478 の限定範囲）

固定本家は `misskey-dev/misskey@8e07cf085adf7009583d234a208e30436f020e26`。fork の基準は `dcdd88fe2973b714eea308ccb98ce8cf73ca2c3a`。機械同期 manifest は `packages/backend-upstream/upstream-sync.json`（SHA-256 `b538162bd380abdb604a514896c7a1bfa8789066c3453fc29eae57c5393b9acd`）で、更新しない。

通常起動が `system/resyncCharts` を毎日 `0 0 * * *`・`immediately:false`・成功/失敗7日保持で登録し、通常 worker が実行する。既存の scheduler ID を upsert する。現形式 `{schemaVersion:1}` と本家の空 payload `{}` を受理する。形式の version metadata は既存 system job と共通の移行方針による差異で、未知形式を DB 読取前に拒否する。

本家の processor は **Drive → Notes → Users** を順番に await する。全体 Drive の `tickMajor()` は空 object を返すので、`Chart.tick()` は claim も保存もしない。この無操作を保ち、Drive の履歴・現在値を再計算したとは扱わない。Notes は `userHost IS NULL / IS NOT NULL` の全件数、Users は既存 `createUsersCharts.resync()` の件数を取得し、hour/day の現在行の total だけを上書きする。指定公開 Notes、凍結/削除済み/システム Users も source と同じ条件で数える。未flushの差分は処理せず、過去行・増減カウンター・利用者別の chart を維持する。

Notes の保存に失敗すれば Users は開始しない。hour/day は独立保存なので片側確定は残る。job retry は現在値を再読取し、確定済みの保存まで rollback したと扱わない。worker の停止は実行中 job を待ち、次の起動は未処理の既存 payload を実行する。

## 本家の比較と実測

`source-probe.mjs` は固定 Git object から literal `tickMajor`（Drive/Notes/Users）、`Chart.tick` の空経路、resync processor、scheduler 定義を取り出し、12観測を保存する。6つの件数観測、processor の成功/各段階失敗4観測、Drive の claim 不在、scheduler で構成する。Repository/logger は double で、本家 full server/PG の実行ではない。実装側は件数出力6件、順序/Notes・Users失敗3件、保存なしDrive・scheduler を直接検査する。Drive の注入失敗は source processor の順序の感度確認で、実装側に失敗可能な Drive 処理を追加しない。

2026-12-04 の実行結果:

- `node docs/superpowers/compatibility/chart-resync/source-probe.mjs --check`: 12観測 PASS。
- 近傍 unit（chart 全体、新 processor、worker 登録、既存 resource 組立）: 271件 / 9 files PASS。
- 実 PG/Redis/listening HTTP（新 resync、既存 Drive/Notes/Users chart、remote cleanup）: 49件 / 5 files PASS。新 resync 3件で既存履歴、全3条件のDrive/per-user不変、日/時境界、未加工件数、scheduler実job・旧payload・未知形式、片側更新失敗と同job retryを確認。
- 実 worker/HTTP process: 2件 PASS。PGのNotes更新を実際に停止してSIGTERMの待機を確認し、再起動・scheduler一意・待機中の旧job、HTTP-onlyの非消費を確認。
- `pnpm --filter backend-next... build`、`typecheck`、変更ファイルlint・SPDX・locale safety: PASS。初回のtest ServerType型エラーとbrace書式は修正した。広域root contractは別途結果を追記する。

再実行は専用Compose project `drive-resync-477` と port `55577 / 56577` を使う。各テストは独立DB/Redis prefixを作る。

```sh
BACKEND_NEXT_TEST_DB_PORT=55577 BACKEND_NEXT_TEST_REDIS_PORT=56577 docker compose -p drive-resync-477 -f packages/backend-next/compose.test.yml up -d --wait postgres redis
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/chart test/unit/job-queue/resync-charts.test.ts test/unit/composition/queue-workers.test.ts test/unit/remote-emoji-resources.test.ts
BACKEND_NEXT_TEST_DB_PORT=55577 BACKEND_NEXT_TEST_REDIS_PORT=56577 pnpm --filter backend-next test:integration test/integration/chart-resync.test.ts test/integration/drive-charts.test.ts test/integration/note-charts.test.ts test/integration/users-charts.test.ts test/integration/remote-note-cleanup.test.ts
BACKEND_NEXT_TEST_DB_PORT=55577 BACKEND_NEXT_TEST_REDIS_PORT=56577 pnpm --filter backend-next test:process test/processes/chart-resync.test.ts
node scripts/check-shipping.mjs --base dcdd88fe29
```

## 残る作業

#477 は Drive 保存/削除本体 #284/#286 と、その確定点からの chart 更新・外部保存の部分失敗比較を残す。#478 は12系列の tick/clean、残る job と既存 scheduler 定義の清掃を残す。resync は本家が対象にする全3系列の順序を満たし、本家TODOの利用者別/instance別 resync を追加しない。#477/#478/#200/#114 と全体移植を完了とはしない。過去証跡は保持し、`predecessor.json` は今回の正確な共通入力差分のみを元のhashへ投影する。

## Webレビュー後の確認

CodeRabbit のテスト独立性2件を修正し、worker 起動を共通beforeAllへ、clock resetと履歴準備をbeforeEachへ移した。失敗境界/日・時境界はそれぞれ単独実行でも検査する。Logger検査は、sink例外を内部で吸収する通常loggerから、info/error自体がthrowする明示stubへ変更した。製品runtimeの変更はない。修正前の実測入力とlogsは保持し、変更後testの実行はreview-evidenceへ別記録する。

再同期と差分保存の競合・未flush差分の再適用は固定本家も持つ [UF-018](../../../backend-next/upstream-findings/packages/backend/src/core/chart/core.md#uf-018-resyncは未flushのtotal差分をそのまま再適用する) と同じ挙動を保持する。通常flushはずれを修復しない。次の日次resyncは現在hour/dayのtotalをその時点の実件数へ戻すが、過去行やinc/decは修復せず、同じ競合があれば再びずれる。安全な並行処理や必ず収束する保証を主張しない。違う整合性保証の採用は別の仕様判断とする。
