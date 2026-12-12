# SystemWebhook の通常配送とテスト送信

[#353](https://github.com/tiramiss-community/tiramiss/issues/353) は [#350](README.md) の設定管理と共通購読を使い、通常の `systemWebhookDeliver` producer、worker、停止下の残ジョブ検査、`POST /api/admin/system-webhook/test` を接続する。固定本家は `8e07cf085adf7009583d234a208e30436f020e26`。

## 配送契約

- 通常投入は共有の有効一覧を読み、`isActive`、`on`、除外 ID で配送先を選ぶ。ジョブ名は webhook ID。URL、secret、イベント名と内容、作成時刻、イベント UUID は投入時の値を使う。設定変更や削除後の残ジョブもその値で送る。
- 通常ワーカーは並列 16、1 秒あたり 16 件。通常ジョブは最大 4 試行、共通の HTTP backoff を使う。完了は最大 30 件、失敗は最大 100 件、どちらも最長 7 日。HTTP POST の `X-Misskey-Hook-Secret`、`X-Misskey-Host`、`X-Misskey-Hook-Id` と JSON envelope は固定本家と比較した。
- 2xx は `Success`。429、5xx、通信失敗は再試行可能。その他の 4xx はその時点で終了する。各試行が `latestSentAt` と `latestStatus` を更新し、通信失敗の status は `1`。更新失敗は診断へ記録し、HTTP の結果で BullMQ を完了させる。通常停止は開始済みの結果書き込みを待つ。
- テスト送信には本人用トークンとモデレーター資格が必要。本番の上限は 15 分に 60 件でロールの rate limit 係数を適用する。指定 ID の設定を取得し、有効状態や購読イベントに関係なく、5 種のダミー payload から指定種別を 1 試行のジョブとして投入する。`override` のうち `url` と `secret` をそのジョブにだけ適用し、他のプロパティは無視する。HTTP 204 は投入や配送を待たず、投入失敗は診断に記録する。開始済みの投入は HTTP 停止時に待つ。

## 比較と再現

固定 Git オブジェクトから、通常の選択・ジョブ生成・配送 processor、test endpoint とダミー payload のメソッドを抽出する。試験は時計・UUID・外部 IO の境界を固定して実メソッドを実行する。別の結合試験で新実装の通常 HTTP・分離 PostgreSQL/Redis・外部 HTTP fake を通し、固定本家のジョブ引数と照合する。停止試験では固定本家メソッドの引数を導入済み BullMQ 6.3.11 で保存し、実ワーカープロセスを停止・再開して待機ジョブと自然な再試行を確認する。比較範囲は抽出メソッドと新実装の通常入口。固定本家サーバー全体の起動は比較範囲外。

```sh
node packages/backend-next/test/fixtures/system-webhook/refresh.mjs
pnpm --filter backend-upstream sync:check
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/job-queue/system-webhook.test.ts test/unit/job-queue/handoff.test.ts test/unit/job-queue/runtime.test.ts test/unit/job-queue/user-webhook.test.ts test/unit/worker-startup.test.ts test/unit/composition/http-app.test.ts test/unit/platform/system-webhook-cache.test.ts test/unit/system-webhook/management.test.ts
pnpm --filter backend-next test:integration test/integration/system-webhook-delivery.test.ts test/integration/system-webhook-admin.test.ts test/integration/business-job-runtime.test.ts test/integration/queue-handoff.test.ts
pnpm --filter backend-next test:process test/processes/queue-handoff.test.ts -t 'fixed SystemWebhook jobs'
pnpm --filter backend-next test:process test/processes/queue-runtime.test.ts
node scripts/check-shipping.mjs
```

2026-12-13 の実測では Node.js 26.13.1、pnpm 12.9.1 と専用 Compose を使用した。

| 検証 | 結果 |
| --- | --- |
| 同期検査・依存順 build・typecheck | PASS |
| 近傍単体 | PASS。8 ファイル 105 件。processor の 5 結果を本家のリクエスト・結果書き込み・戻り値と比較 |
| 実 HTTP・PostgreSQL・Redis | PASS。4 ファイル 58 件。テスト payload 全 5 種、認可・本番上限、選定と設定変更、HTTP と結果更新の部分完了、旧ジョブの検査 |
| SystemWebhook 停止・再開 | PASS。対象 1 件。残ジョブのバイト列不変、待機・遅延ジョブ、自然 retry、通常終了 |
| Queue runtime process | PASS。1 ファイル 19 件。SystemWebhook worker の Redis 接続切断で Supervisor が停止 |
| 変更ファイル lint・SPDX・locale safety | PASS |

実依存試験は[専用 PostgreSQL と Redis](../../../../packages/backend-next/README.md#検証)を使用。設定管理の結合試験用に `redis-pubsub` も起動する。handoff の全体結果には system 定期ジョブの blocker も含まれる。SystemWebhook の適合は検査結果の同キュー行で確認する。

通報・解決・モデレーター不在・ユーザー作成の実業務入口は所有 slice と [#453](https://github.com/tiramiss-community/tiramiss/issues/453) で照合する。システム定期 queue は [#199](https://github.com/tiramiss-community/tiramiss/issues/199)、完全停止での全キュー切替は [#139](https://github.com/tiramiss-community/tiramiss/issues/139) が扱う。
