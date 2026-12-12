# #551 の管理監査比較

親は [#194](https://github.com/tiramiss-community/tiramiss/issues/194)。SystemWebhook は [#350](README.md)、連合先の停止・解除・管理メモは [#362](../instance-audit/README.md) の通常 HTTP 入口を使う。2026-12-12 の比較対象は固定本家 `8e07cf085adf7009583d234a208e30436f020e26`、新実装の基準は develop `e74afa2daabc68beea65eee0ba36adf69b654560`。

| 種別 | 対象 ID・操作者・監査条件 |
| --- | --- |
| `createSystemWebhook` | 保存成功時に1件。操作者の userId、`info.systemWebhookId`、作成後の行全体を `info.webhook` に記録 |
| `updateSystemWebhook` | 保存成功時に1件。操作者の userId、`info.systemWebhookId`、保存前後の行全体を `info.before` と `info.after` に記録。同じ設定値の再送信でも時刻を採り直して監査を記録 |
| `deleteSystemWebhook` | 削除成功時に1件。操作者の userId、`info.systemWebhookId`、削除前の行全体を `info.webhook` に記録 |
| `suspendRemoteInstance` | 実効的な未停止から停止に変わる場合に1件。操作者の userId と `info.{id,host}` を記録 |
| `unsuspendRemoteInstance` | manual / gone / automatic の停止状態から解除する場合に1件。操作者の userId と `info.{id,host}` を記録 |
| `updateRemoteInstanceNote` | メモ値が変わる場合だけ1件。操作者の userId、`info.{id,host}`、メモの before / after を記録 |

SystemWebhook の作成・更新・削除の成功を、root・管理者・モデレーターの通常トークンで確認した。固定本家の literal endpoint コールバック、service、packer は新実装と同じスキーマの実 PostgreSQL 上で実行する。ID と更新時刻を束縛し、監査と通知の呼び出しを記録する。新実装の監査は全行を PostgreSQL から読み、行順に依存せず操作者・種別・完全な info・総件数を照合する。固定本家の認証基盤や監査の実 INSERT はこの比較ハーネスの範囲外。

| 境界 | SystemWebhook の観測 |
| --- | --- |
| 変更なし | 既存値と同じ設定で更新し、固定本家と同じく監査1件を観測。読み取り前後の同じ対象に結び付く |
| 不存在 | 更新・削除は固定本家の repository が拒否。通常 HTTP では 500、監査と通知は0件 |
| 無権限 | ゲスト、アプリトークン、無効トークン、一般、期限切れ、凍結の書き込みは 400 / 401 / 403。既存行と監査・通知に変化なし |
| 設定保存失敗 | 実 PostgreSQL の trigger で INSERT / UPDATE / DELETE をそれぞれ拒否。両実装で設定は不変、監査と通知は0件。通常 HTTP は 500 |
| 監査保存失敗 | 実 PostgreSQL で監査書き込みを待たせ、その間に通常 HTTP 成功と Redis 通知を確認。制約で監査を拒否した後も確定済みの設定を保持し、各種別の診断を確認 |

新実装の対象行ロック、トランザクション内での前後値の取得、コミット後の診断と終了時の待機は [#350 の記録](README.md) を参照する。連合先の同値・不存在・無権限・保存拒否・監査拒否は [#362 のテストに接続した先行比較](../instance-audit/README.md) を再実行した。こちらの本家側は literal コールバックと `toPuny` を実行し、repository や監査等にテスト用の実装を使う。以前の #551 の部分証跡は、当時実装されていた範囲を示す。

## 再実行

Node v26.13.1。専用 Compose `backend-next-wave-551` の PostgreSQL 57451、Redis 58451、購読用 Redis 58452 を使用した。

```sh
export BACKEND_NEXT_TEST_DB_PORT=57451 BACKEND_NEXT_TEST_REDIS_PORT=58451 BACKEND_NEXT_TEST_PUBSUB_REDIS_PORT=58452
docker compose -p backend-next-wave-551 -f packages/backend-next/compose.test.yml up -d --wait postgres redis redis-pubsub
node packages/backend-next/test/fixtures/system-webhook/refresh.mjs
git diff --exit-code -- packages/backend-next/test/fixtures/system-webhook/source.json
UPSTREAM_ROOT="$PWD" node docs/superpowers/compatibility/remote-user/instance-admin-source-probe.mjs --check
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/federation/instance-admin.test.ts test/unit/system-webhook/management.test.ts
pnpm --filter backend-next test:integration test/integration/system-webhook-admin.test.ts test/integration/instance-audit.test.ts test/integration/instance-admin.test.ts
docker compose -p backend-next-wave-551 -f packages/backend-next/compose.test.yml down
```

PASS。固定 SystemWebhook fixture の再抽出、固定連合先59観測、近傍単体61件、通常 HTTP・実 PostgreSQL / Redis 138件（SystemWebhook 20件、連合先監査92件、既存連合先管理26件）、build と型検査。[照合した入力と測定件数](audit-551-evidence.json)

SystemWebhook と連合先の6監査種別が #551 の範囲。業務管理 API と配送の所有は #198 / #215、監査取得は #532 にある。#194 と #114 には残作業がある。
