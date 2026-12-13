# 管理者向け監査ログ取得 #532

通常 HTTP の `POST /api/admin/show-moderation-logs` で既存の `moderation_log` を読む。root・管理者ロール・委任トークンの `read:admin:show-moderation-log` を既存の共通認可で検査する。ログの利用者は #297 の匿名向け `UserDetailedNotMe` を使い、管理者本人のログにも非公開件数・メモ・モデレーション情報・MFA 情報を出さない。

固定本家は `8e07cf085adf7009583d234a208e30436f020e26`。検証は固定 endpoint callback、`QueryService` のページング、`ModerationLogEntityService` の単件と一括、`UserEntityService` の詳細表示を同じ隔離 PostgreSQL データに適用し、新実装の実トークン・listening HTTP と照合する。固定側の認可は `ApiCallService` の権限検査部分と明示した role facts で再生する。`QueryService` と認可部分は #537、利用者表示は #297 の固定入力を再利用する。固定側の認証・Nest サーバーの全起動、実際の外部 actor 取得、ピン留め Page の詳細表示はこの比較の範囲外。直接の単件 pack で使うピン留め Note は ID と本文を照合する。一覧では匿名の一括 pack がピン留め Note を空にする。

- **認証・認可と入力**。native root・管理者・正しい委任スコープを許可。匿名・不正トークン・一般ユーザー・モデレーター・期限切れロール・停止中の管理者・スコープ違いを拒否。認可は入力検証に先行する。GET は 405。
- **ページとフィルター**。既定 10 件と上限 100 件、排他的 ID・日時カーソル、since のみ昇順、両端または until の降順、ID 優先、日時 0、空結果を照合。種別・利用者・JSONB テキストに対する大小文字を区別しない部分一致を SQL で適用する。バックスラッシュ・`%`・`_` はリテラルとして検索し、空文字の種別と保存済み旧種別も照合する。
- **表示と非変更**。ログ ID 由来の時刻、同じ利用者の複数行、local と remote の匿名表示、入れ子の `info` を照合。単件は ID・取得済み行・pack 済み利用者を受け付け、不在 ID と一括材料の利用者欠落を失敗として返す。実 PostgreSQL のログ表またはプロフィール表が読めない場合は HTTP 500。通常・空・入力失敗・SQL 失敗・回復後に DB の監査ログ全行と `info` が同じであることを確認した。

利用者の共有表示が保存済み移行先の解決や legacy Page の互換変換を行うときは、従来の #297 の処理を適用する。外部移行先の解決でユーザーが登録される場合や legacy Page の本文が更新される場合があり、非変更の確認対象は監査ログ行。管理操作と appender の追加移植は親 #194 の各子 Issue が所有する。

## 再実行

[専用の PostgreSQL・Redis の起動手順](../../../../packages/backend-next/README.md#検証)。

```sh
pnpm --filter backend-next... build
pnpm --filter backend-next typecheck
pnpm --filter backend-next test:integration test/integration/moderation-logs-read.test.ts test/integration/moderation-log.test.ts test/integration/user-detail.test.ts
node scripts/check-shipping.mjs
```

実 HTTP・PostgreSQL の監査取得 37 件と、既存の監査追記および利用者詳細表示の 19 件を確認する。
