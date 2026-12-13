# 詳細ユーザー共通表示（#297）

比較元は本家 Misskey `8e07cf085adf7009583d234a208e30436f020e26` の [UserEntityService](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/entities/UserEntityService.ts)。新実装の呼び出し口は `createUserDetailReader` の `readOne(userId, viewerId, now)` と `readMany(userIds, viewerId, now)`。閲覧者 ID は呼び出し側が認証済みの ID または匿名の `null` を渡す。`readMany` は存在する ID を入力順に一度ずつ返す。本家の ID 入力ではDBから戻った順が使われるため、比較では利用者の表示順を別に照合する。

UserLite を既存の Note 作者読取から組み立て、UserDetailed の Profile・関係・件数・Role/policy・memo・ピンを重ねる。Profile、関係、pin と MFA キー有無は PostgreSQL から取得する。Role/policy は同じ `now` で評価し、付与期限と同時刻になったロールを除く。匿名の単体取得にはピン留め Note が入り、一括取得には空のピン配列が入る。Page の作者は UserLite で描画する。閲覧者本人または moderator だけに MFA フラグを返し、moderator だけにモデレーションメモを返す。

`alsoKnownAs` は保存済み URI を照会し、見つからない個別参照を落とす。空や未設定の配列は `null`、設定された参照が全件見つからない場合は `[]` になる。`movedTo` は既存の actor 取得・登録を利用し、解決失敗は `null` にする。MFA は本家の `user_security_key` Entity を同期し、既存migrationが作成したテーブルのキー有無だけを取得する。

## 再実行

専用 PostgreSQL / Redis / Meilisearch を起動してからリポジトリルートで実行する。

```sh
pnpm --filter backend-upstream sync:check
pnpm --filter backend-upstream test
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test:integration test/integration/user-detail.test.ts
```

実PG上の製品compositionと、既存fixtureから SHA-256 を検証して取り出した本家 `pack`、`packMany`、関係読取等のメソッドを比較する。比較用本家メソッドは実 TypeORM repository と固定した補助サービスを使う。入れ子は Note の ID・本文と、Page の ID・タイトル・作者 ID・isLiked を比較する。Note・Page 自体の全フィールドと外部通信は既存の各機能比較で追跡する。専用の remote fake で movedTo の新規登録・失敗と alias の未取得を、また権限の期限・本人共通部分、欠損 User/Profile、migration履歴とschemaを検査する。

公開 `users/show`、PV、本人専用出力・未読・秘密情報は各後続Issueで接続する。MeDetailed の全体や Move の変更系処理、キー登録もそれぞれの担当範囲で追跡する。
