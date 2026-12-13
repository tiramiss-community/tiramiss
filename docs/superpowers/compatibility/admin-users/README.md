# 管理ユーザーの検索・詳細・IP 取得（#534）

[#194](https://github.com/tiramiss-community/tiramiss/issues/194) のユーザー読取 4 API を通常 HTTP に接続した。比較元は Misskey `8e07cf085adf7009583d234a208e30436f020e26`。共通詳細表示は [#297 の読取](../user-detail/README.md) を利用する。

| API | 必要な権限と委譲 scope | 照合した契約 |
| --- | --- | --- |
| `admin/accounts/find-by-email` | 管理者、`read:admin:account` | 保存済みメール文字列の完全一致。閲覧者を匿名として単体の `UserDetailedNotMe` を返す。非一致は HTTP 400 の `USER_NOT_FOUND`。 |
| `admin/get-user-ips` | 管理者、`read:admin:user-ips` | 対象の保存済み IP を ID 降順で最大 30 件返す。各要素は `ip` と保存日時の `createdAt`。対象不存在や履歴なしは空配列。 |
| `admin/show-user` | モデレーター以上、`read:admin:show-user` | 管理専用のプロフィール設定とログイン履歴、実効ポリシー、ロール表示と有効な付与を返す。モデレーターから管理者の詳細、対象 User/Profile の不存在は本家と同じ HTTP 500 の `INTERNAL_ERROR`。 |
| `admin/show-users` | モデレーター以上、`read:admin:show-user` | 状態・由来・ユーザー名前方一致・ホスト完全一致・8 種のソート・limit/offset を組み合わせる。認証した閲覧者として共通詳細を返す。本人専用フィールドは [#338](https://github.com/tiramiss-community/tiramiss/issues/338) に残るため、対応表では partial。 |

一覧の `admin`・`moderator`・`adminOrModerator` は、期限切れを含む保存済みロール付与を対象にする。root や条件ロールから得た暗黙の権限は一覧の状態条件に加えない。呼び出し元の認可、個別詳細の管理者判定、表示するロールと実効ポリシーには有効な権限を使う。個別詳細の `maxFileSizeMb` は本家設定キー `maxFileSize` のバイト値から計算する。既定は 250 MiB。

固定本家の endpoint callback・入力 schema・RoleService・RoleEntityService を実 PostgreSQL 上で実行し、同じ保存済みユーザー、メール、IP、ロール、ログイン履歴を使う製品 HTTP と照合する。比較元の共通ユーザー表示は #297 と同じ固定 UserEntityService を使用する。ソース断片のファイル・行・SHA-256 は [fixture manifest](../../../../packages/backend-next/test/fixtures/admin-users/manifest.json) に記録した。共通認可の固定断片と Ajv を利用し、本家側の認証・キャッシュ・一部の別機能は明示的なテスト binding を渡す。実トークン照合とルーティングは製品 HTTP で確認する。

専用 DB の migration で既存の `signin` テーブルと履歴を利用し、同期した Entity を schema 検査に含める。テストは IP の ID 順と日時順が異なる行、複数利用者、IPv4/IPv6、メールの大文字小文字、期限切れ・条件ロール、匿名・一般・停止・root・管理者・モデレーター・委譲 scope、本人を含むページを使用する。IP 記録を無効とした検証環境で、読取後に監査ログ・IP・ログイン履歴の状態を照合した。

## 再実行

専用 PostgreSQL と Redis を起動してからリポジトリルートで実行する。並行実行の公開ポートは `BACKEND_NEXT_TEST_DB_PORT` と `BACKEND_NEXT_TEST_REDIS_PORT` で指定する。

```sh
pnpm --filter backend-upstream sync:check
pnpm --filter backend-upstream test
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/config.test.ts test/unit/role
pnpm --filter backend-next test:integration test/integration/admin-users.test.ts test/integration/migrations.test.ts test/integration/moderation-logs-read.test.ts test/integration/user-detail.test.ts
node scripts/backend-contract-inventory.mjs --check
```

一覧の本人専用項目は固定本家プロジェクションから除いた上で共通部分を照合する。#297 のピン留め Note の承認済み上限を引き継ぐ。固定本家の Nest/Fastify 全体起動、キャッシュ鮮度、障害中の診断文言全体、ユーザー変更・停止・ログイン履歴の書込みは別範囲に残る。

## 実測

- PASS: 同期差分なし、同期テスト 5 件、依存順 build・型検査、設定・Role 単体 273 件。
- PASS: PostgreSQL 18 / Redis 8 と通常の listening HTTP で 105 件。内訳は管理ユーザー 47 件、既存の migration/schema 6 件と、共通ユーザー詳細・監査ログの近傍回帰 52 件。
- PASS: 変更ファイルの lint、SPDX、locale safety。
- PASS: 実 PostgreSQL / Redis の既存 Role HTTP 60 件。
- PASS: hashtag catalog・監査ログ取得・Role・対応表の近傍契約 47 件。共有ファイル 13 件を変更前のバイト列へ復元し、実測入力 33 件を実装コミットの SHA-256 と照合した。

実測入力と件数は [evidence.json](evidence.json) に保存した。[predecessor.json](predecessor.json) は既存の実測記録を再検査するときに #534 の差分を巻き戻す。

## PR #751 レビュー追記

公開型を `MiAdminUserListInput` と `MiAdminUsersEndpoint` に改名した。変更した 4 ファイルを [型名変更の差分記録](type-prefix-predecessor.json) から実測入力へ復元し、生成される JavaScript が一致することを確認した。

PASS — 型検査、HTTP composition 27 件、管理ユーザー HTTP/PG 47 件、近傍の証跡検査 7 件、対応表検査。
