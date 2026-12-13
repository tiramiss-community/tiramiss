# 詳細ユーザー共通表示（#297）

比較元は本家 Misskey `8e07cf085adf7009583d234a208e30436f020e26` の [UserEntityService](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/entities/UserEntityService.ts)。新実装の呼び出し口は `createUserDetailReader` の `readOne(userId, viewerId, now)` と `readMany(userIds, viewerId, now)`。閲覧者 ID は呼び出し側が認証済みの ID または匿名の `null` を渡す。`readMany` は存在する ID を入力順に一度ずつ返す。本家の ID 入力ではDBから戻った順が使われるため、比較では利用者の表示順を別に照合する。

UserLite を既存の Note 作者読取から組み立て、UserDetailed の Profile・関係・件数・Role/policy・memo・ピンを重ねる。Profile、関係、pin と MFA キー有無は PostgreSQL から取得する。Role/policy は同じ `now` で評価し、付与期限と同時刻になったロールを除く。匿名の単体取得にはピン留め Note が入り、一括取得には空のピン配列が入る。Page の作者は UserLite で描画する。閲覧者本人または moderator だけに MFA フラグを返し、moderator だけにモデレーションメモを返す。

`alsoKnownAs` は保存済み URI を照会し、見つからない個別参照を落とす。空や未設定の配列は `null`、設定された参照が全件見つからない場合は `[]` になる。`movedTo` は既存の actor 取得・登録を利用し、解決失敗は `null` にする。詳細表示と Note メンションは、自分の登録トランザクションで User・Profile・公開鍵を確定してから共通の登録後処理を呼ぶ。詳細表示では Profile の保存失敗を注入し、User が残らずインスタンス登録も始まらないことを確認した。MFA は本家の `user_security_key` Entity を同期し、既存migrationが作成したテーブルのキー有無だけを取得する。

## 照合した境界

- 一括取得では、対象と閲覧者の User、Meta、Role 定義、Role 割り当てを共有する。ピンや Page を持たない 2 人・12 人の実 PG 検証では、これらのテーブルへの SELECT は各 1 回。割り当ての条件には対象と閲覧者の全 ID が入る。
- 関係は閲覧者と対象 ID の集合で両方向を絞り、メモは同じ閲覧者の対象分を 1 回の SELECT で取得する。実 PG で対象 1・2・12 人を比較し、関係は 8 回、メモは 1 回の SELECT だった。MFA のキー有無は、閲覧者本人または moderator が閲覧し、かつ対象ユーザーが二要素認証を利用している場合だけ一括照会する。鍵の有無に必要なユーザー ID だけを 1 回の SELECT で取得する。対象外の関係、別の閲覧者のメモ、匿名時のメモ非照会を確認した。既存の関係読取は対象 ID を省略した全件取得にも対応する。
- ピン留め Note のリアクションは固定本家の `NoteEntityService.packMany` と `populateMyReaction` を実行して比較した。作成 2 秒以内の pin、保存済みリアクション、Redis 内の差分優先、引用先がピンにも入っている場合と入っていない場合を照合した。Redis と閲覧者のリアクション行はピン本体の ID で取得する。引用先だけの Redis キー異常は共通詳細表示に影響せず、その Note もピンに含まれる場合はエラーになることを実 Redis で確認した。固定メソッドの切り出し範囲は 28–49、236–274、476–565 行。
- ユーザー承認により、ピン留め Note は既存の Note API と同じ 64 階層・256 件の上限を適用する。1 件のピン留めとその参照がどちらかを超過すると `NOTE_READ_BUDGET` で詳細取得全体が失敗する。単独では収まる複数のピンは、分割して全件を返す。別バッチのピンを引用した場合も、その Note の Redis 内のカスタム絵文字を URL 付きで描画する。実 PG の保存済みデータで 64/65 階層と、合計 257 件のピンを検証する。固定本家のピン留めでは、`NoteEntityService.pack` が引用先を再帰的に展開し、新実装と同じ上限判定はない。[固定本家の引用先展開](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/entities/NoteEntityService.ts#L443-L449)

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
