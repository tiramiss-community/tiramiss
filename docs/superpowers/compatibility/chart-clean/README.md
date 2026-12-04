# chart clean の通常 system job（#478 の限定範囲）

固定本家 `misskey-dev/misskey@8e07cf085adf7009583d234a208e30436f020e26`、fork 基点 `c8fa953c1e`。機械同期 manifest `packages/backend-upstream/upstream-sync.json` は変更しない。

`cleanCharts` を既存 system worker と日次 scheduler（`0 0 * * *`、即時実行なし、成功/失敗7日保持）へ登録する。同じ scheduler ID を upsert して既存定義を置き換え、並行起動・再起動でも1定義を維持する。他の所有者の scheduler は保存する。本家の空 payload `{}` と既存移行方針の `{schemaVersion:1}` を受理し、未知形式を保存前に拒否する。

本家の12系列順を維持する。`federation`、`activeUsers`、`perUserPv` だけが `uniqueIncrement` を持ち、それぞれ hour/day の `unique_temp___*` 配列を空にする。他9系列は本家でも無操作で、未移植 writer を作らずその動作を保つ。時刻は各系列の開始時に取得し、秒へ切り捨てる。日付を UTC 午前0時へ丸めず、厳密に `now - 72h < date < now - 24h` を使う。集計済み数値、全グループ、境界上/外の配列、行数・ID・migration 履歴を保持する。履歴削除や retention の実装ではない。

系列は順に await、同系列の hour/day は並行する。片側更新の失敗は先に確定した更新を取り消さず後続系列を開始しない。通常 BullMQ retry は新時刻の窓で再実行する。失敗で job が終了しても残る sibling 更新を追跡し、worker 終了時には DB 解放前に待つ。

## 比較と検証

`source-probe.mjs` は固定 Git object の literal `Chart.clean()`、12 schema、`CleanChartsProcessorService.process()` と scheduler 定義を実行し、26観測を `source-observations.json` へ保存する。Repository・logger・時刻は double で、本家 full server/PG の比較ではない。全 schema の unique metric、12系列順、実際に失敗し得る3系列の中断順、同一 window と scheduler を実装側に結ぶ。source processor の無操作系列への注入失敗は感度確認で、製品に失敗可能な無操作を加えない。

実 PG/Redis では24テーブルの全列を取得し、8つの秒境界と grouped table の複数グループを準備して更新前後を照合する。実 scheduler job、旧 payload、未知 payload、片側失敗と通常自動 retry を確認する。実 process は SIGTERM 待機/再起動、既存定義の置き換えと他所有者の保持、HTTP-only の非消費、片側失敗後にも残る sibling の終了待機を確認する。

専用 Compose project `chart-clean-478`、DB port `55478`、Redis port `56578` を使用する。各テストはさらに独立 DB/Redis prefix を作る。

```sh
BACKEND_NEXT_TEST_DB_PORT=55478 BACKEND_NEXT_TEST_REDIS_PORT=56578 docker compose -p chart-clean-478 -f packages/backend-next/compose.test.yml up -d --wait postgres redis
node docs/superpowers/compatibility/chart-clean/source-probe.mjs
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/chart test/unit/job-queue/clean-charts.test.ts test/unit/job-queue/resync-charts.test.ts test/unit/composition/queue-workers.test.ts test/unit/remote-emoji-resources.test.ts
BACKEND_NEXT_TEST_DB_PORT=55478 BACKEND_NEXT_TEST_REDIS_PORT=56578 pnpm --filter backend-next test:integration test/integration/chart-clean.test.ts test/integration/chart-resync.test.ts test/integration/remote-note-cleanup.test.ts
BACKEND_NEXT_TEST_DB_PORT=55478 BACKEND_NEXT_TEST_REDIS_PORT=56578 pnpm --filter backend-next test:process test/processes/chart-clean.test.ts test/processes/chart-resync.test.ts
node scripts/check-shipping.mjs --base c8fa953c1e
```

## 残る範囲

#478 は全12系列 tick、他の旧 scheduler 定義の清掃、停止下 checker を含む最終切替 #139 への引き継ぎを残す。cleanCharts の固定 ID と既存 payload の再起動を確認したことを、全 system queue の handoff 完了とはしない。#477 の Drive 操作への producer 接続、他系列の writer/API、#200/#114 全体は未完了。

## 実測（2026-12-04）

製品コミット `c9b094ecb85fa403bcd15d2bdfe2eaedd5cdf668` の固定検証を `current-evidence.json` と logs へ保存した。source 26観測、sync、build/typecheck、近傍 unit 289件/11 files、実 PG/Redis 33件/3 files、実 worker/HTTP process 5件/2 files、shipping はすべて PASS。既存 resync と remote-note cleanup の併用も含む。

独立レビューは上記 runtime に機能上の blocker なし。指摘されたテストの字下げ・末尾空白を修正し、scheduler の最初の job が未来時刻の delayed 状態であることを実測する assert を追加した。テストだけの変更後に unit 7件、PG/Redis 2件、process 3件を再実行し PASS。元の計測入力・logs は保持し、変更後は `review-evidence.json` に別記録する。
