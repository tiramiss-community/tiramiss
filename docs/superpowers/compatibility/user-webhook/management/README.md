# 利用者 Webhook 設定 CRUD（#443）

通常の HTTP 入口で `i/webhooks/create`・`delete`・`list`・`show`・`update` を提供する。read/write の `account` scope と本人所有を判定し、作成時は有効な Role の `webhookLimit` と無効な設定を含む本人の全行を比較する。設定は従来の `webhook` に保存する。

- 作成時の `secret` は省略すると空文字、`active` は DB 既定値の `true`。イベント設定に8種を受け付ける。URL は固定本家の文字列と長さの検証を適用する。
- 更新は指定された設定列だけを書き、`secret: null` は空文字を保存する。本人 ID だけの更新には固定本家と同じ TypeORM の空更新エラーが返る。本人以外と未知 ID は操作固有の `NO_SUCH_WEBHOOK` になる。
- 更新・削除は所有者条件を mutation に含め、保存した行または削除した行を同じ SQL の `RETURNING` から取得する。固定本家は操作の前後に個別の照会を行う。Redis 通知は保存成功後に開始し、HTTP 終了時は開始済みの通知を待つ。通知失敗は診断に出し、保存結果を維持する。
- 作成・更新・削除の通知に応じて次回の対象を選ぶ。投入済みの URL と secret は出力先とヘッダーに引き継ぐ。`reaction` は設定として保持し、通常配送は既存7種のまま扱う。

## #735 のレビュー対応

- 件数確認から作成までを利用者行の `FOR NO KEY UPDATE` と `READ COMMITTED` トランザクションで直列化する。待機後の件数取得は先の作成のコミットを参照し、公開通知はコミット成功後に開始する。固定本家は件数確認と作成を独立して行う。
- 設定通知で active 一覧を無効化し、次の投入時にプライマリから再取得する。固定本家は通知の行をキャッシュに直接適用する。無効化後に到着した以前の読み取り結果は破棄する。新実装のキャッシュは取得開始から最大30秒間再利用し、購読が未確立の間は取得結果を保持しない。通知を受け取れなかった場合も TTL 到達後の投入で再取得する。
- 実 PostgreSQL の行ロックで同時作成を待たせ、同じ利用者の最後の枠を一方だけが確保し、別の利用者が作成できることを確認する。遅延制約のコミット拒否で保存と通知が残らないことも確認する。実 PostgreSQL・Redis で通知逆順、TTL、削除後の遅着通知を検証し、旧ジョブの実配送を回帰確認する。

## 比較と検証

固定本家 `8e07cf085adf7009583d234a208e30436f020e26` の5 endpoint、`Endpoint` の入力検証、`MiRepository.insertOne` と同期済み Entity を専用 PostgreSQL で実行し、[28ケースの観測値](observations.json)を採取した。Role の上限・ID 生成・通知記録は probe の入力と観測点に固定した。観測値には入力 corpus と固定ソースの SHA-256 を記録している。

新実装は通常の TCP/HTTP、実トークン、PostgreSQL と Redis で同じ28ケースの応答・行・通知を照合する。別ケースで scope・凍結・Role 割当による上限・insert/update/delete の DB 拒否を確認する。配送試験は通常 `notes/create` から既存 queue に投入し、設定変更・停止・削除を経た旧 snapshot を fake HTTP 宛先で観測する。固定本家のフレームワーク全体と認証は source probe の比較範囲外。

[専用依存先を準備](../../../../../packages/backend-next/README.md#検証)し、repo root で実行する。

```sh
pnpm --filter backend-next... build
node docs/superpowers/compatibility/user-webhook/management/source-probe.mjs --check
pnpm --filter backend-next test:integration test/integration/user-webhook-management.test.ts test/integration/user-webhook.test.ts
```

親 [#197](https://github.com/tiramiss-community/tiramiss/issues/197) の次の作業はテスト送信 [#444](https://github.com/tiramiss-community/tiramiss/issues/444) と実業務入口からの7種比較 [#445](https://github.com/tiramiss-community/tiramiss/issues/445)。
