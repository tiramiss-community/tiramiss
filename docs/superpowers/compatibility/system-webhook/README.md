# SystemWebhook 設定管理

[#350](https://github.com/tiramiss-community/tiramiss/issues/350) の比較対象は、固定本家 `8e07cf085adf7009583d234a208e30436f020e26` の設定 CRUD、有効一覧キャッシュ、内部通知、監査記録。

通常 HTTP の `POST /api/admin/system-webhook/{create,delete,list,show,update}` は本人用トークンとモデレーター資格を要求する。一覧は ID 昇順で、`isActive` が指定されれば等値、空でない `on` は全指定イベントを含む行を返す。作成・更新の `secret` の省略値は空文字。URL の検査は本家の文字数制約に従う。作成・更新・取得・一覧は本家の日時文字列と nullable な配送結果を含む。削除成功は 204。未知 ID は show が固有の 404、更新・削除が TypeORM 由来の内部エラー。

本家 Entity は正規同期し、既存の本家 migration がテーブルを作る。新実装は更新・削除で対象行をロックし、更新前後の読み取りと書き込みを同じトランザクションで行う。更新時刻はロック取得後に採時し、監査の時刻は保存後の監査開始時に採時する。コミット後にローカルキャッシュを無効化して Redis 通知と監査追記を順に開始する。応答は両効果の完了を待たない。通知・監査の失敗は診断に残り、互いの完了を妨げない。結合試験は PostgreSQL で監査挿入を保留してから拒否し、応答・保存・Redis 通知が完了していることを確認する。設定の更新失敗時は保存・通知・監査が発生しない。別の PostgreSQL 接続でロックした同じ行に HTTP 更新を2件送り、ロック解放後の時刻と、直前の保存値を持つ監査を確認する。

有効一覧は内部通知を受けて無効化し、primary から再取得する。通知が取得中に来た場合は世代を照合して古い取得結果を破棄する。固定本家は通知でメモリ上の一覧を直接更新するため、取得中に受けた変更が取得結果で上書きされることがある。購読切断時も一覧を無効化し、購読可能になるまで DB 読み取りをキャッシュしない。通知が届かない場合にも再取得できるよう、空の結果を含めて取得開始から30秒で有効期限が切れる。キャッシュを参照しても有効期限は延びない。期限より長くかかった取得はその呼び出しに返し、以後の呼び出しでは再利用しない。

## 再現

固定 Git オブジェクトから設定 API のメタデータ、入力 schema、コールバック、サービス・packer メソッドを抽出する。

```sh
node packages/backend-next/test/fixtures/system-webhook/refresh.mjs
pnpm --filter backend-upstream sync:check
pnpm --filter backend-upstream test
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/package-imports.test.ts test/unit/system-webhook/management.test.ts test/unit/platform/system-webhook-cache.test.ts test/unit/composition/http-app.test.ts
pnpm --filter backend-next test:integration test/integration/system-webhook-admin.test.ts test/integration/migrations.test.ts
```

結合試験では通常の HTTP 入口・専用 PostgreSQL・Redis 購読を使う。本家比較では抽出した literal コールバック、サービス、packer を同じスキーマの PostgreSQL に接続し、ID・更新時刻と外部通知先を束縛する。本家サーバー全体の起動や認証基盤は比較対象外。認可・HTTP ステータスは新実装の通常入口で検証する。配送 handler・テスト送信・業務 producer は [#353](https://github.com/tiramiss-community/tiramiss/issues/353) と [#453](https://github.com/tiramiss-community/tiramiss/issues/453) で追跡する。
