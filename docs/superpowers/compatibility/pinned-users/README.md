# #530 固定ユーザー一覧とプロモーション既読

固定本家は `8e07cf085adf7009583d234a208e30436f020e26`。実装基準は `9377caf09d`（PR #750 マージ後）。先行する #297 の UserDetailed 共通 reader は PR #747 で取り込み済み。

通常の `POST /api/pinned-users` は共有 Meta の `pinnedUsers` を読み、アカウント名だけを小文字化してホストと照合する。ホスト省略はローカル、明示したホストはその値で照合する。設定順・重複を保ち、不存在アカウントを省く。入力は空のオブジェクトを受け付け、追加プロパティを許容する。匿名と有効なトークンを受け付け、トークンが無効なら共通認証エラーを返す。凍結アカウントや scope のないアプリトークンも公開一覧を取得できる。

固定本家の endpoint callback と Acct.parse を、固定ファイルの SHA-256 を検査して結合試験で実行する。既存の固定 UserEntityService packMany/pack と実 TypeORM repository を組み合わせ、通常 listening HTTP と比較する。補助サービスには固定の Role/policy・絵文字・連合インスタンス・未読の値を渡す。ピン留め Note は ID と本文を照合する。UserDetailedNotMe では匿名、凍結済みのフォロワー、scope なしのアプリトークン、モデレーターを比較し、閲覧者別の関係・メモ・件数・MFA/モデレーション項目が一致する。空設定と不存在のみの設定は PostgreSQL の保存値と実 Redis の `metaUpdated` を通して確認する。User と Profile の読取を個別に失敗させ、本家 callback の SQLSTATE と HTTP の 500 `INTERNAL_ERROR` を照合する。共通認証・入力エラーと GET 405 は通常 HTTP で確認し、本家の登録・認可・入力定義を参照した。本家フルサーバーの起動は比較範囲外。

本家が認証済みの本人を返す際、`schema: 'UserDetailed'` は MeDetailed の設定・未読・ポリシー等も追加する。#297 の共通 reader を実際の閲覧者で使用し、本人向けの共通項目・件数・ピン・MFA を確認した。MeDetailed 固有項目は #338 の担当であり、契約表の `api:pinned-users` は部分実装とする。本家の DI Meta は起動時初期化とイベント更新、新実装の共有 cache は必要時初期化・定期更新・イベント更新を行う。テストは `metaUpdated` が届く経路を比較した。ユーザー ID 解決と共通 reader の行取得は別の読取なので、その間にユーザーが削除されると新実装はその行を省く。レプリカ利用時に二段階で可視状態が変わる場合も同様の差が起こり得る。レプリカによる差は未検証。

空設定または全件不存在と Profile テーブル欠損が同時に起きた場合、本家は空の ID 集合でも Profile を照会して失敗し、新実装の共通 reader は照会を省いて 200 と空配列を返す。この障害時の差も固定 callback と実 DB で確認した。

アカウント照会の一つが失敗した場合、HTTP 500 を確定する前に開始済みの照会を待ち、HTTP 停止中も DB 接続の使用を終えるまで要求を保持する。

既存 `promo/read` は [固定本家 callback と実 PostgreSQL の比較](../promo-read/README.md) を継承し、Note 存在確認、閲覧者ごとの行、重複時の既存 ID 維持、認証・scope・凍結、Note 不存在、DB の読取/書込エラーを再検証した。固定本家は `PromoNote` を照会せず、未プロモーションの Note にも既読を保存する。既存 [#542 の管理作成](../promo/README.md) のテストは PromoNote 定義・保存の近傍回帰として実行する。タイムラインのプロモーション選出、親 #193 / #114 の完了は別途判定する。

## 再実行

リポジトリ指定の Node と pnpm を使用する。専用 Compose プロジェクトと空きポートを割り当てる。

```sh
export BACKEND_NEXT_TEST_DB_PORT=25301 BACKEND_NEXT_TEST_REDIS_PORT=25302
docker compose -p b751promo -f packages/backend-next/compose.test.yml up -d --wait postgres redis
pnpm --filter backend-upstream sync:check
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/composition/http-app.test.ts test/unit/promo-read.test.ts test/unit/promo.test.ts
pnpm --filter backend-next test:integration test/integration/pinned-users.test.ts test/integration/promo-read.test.ts test/integration/promo.test.ts test/integration/user-detail.test.ts test/integration/migrations.test.ts
node docs/superpowers/compatibility/promo-read/source-probe.mjs --check
node scripts/backend-contract-inventory.mjs --check
node scripts/check-shipping.mjs --base 9377caf09d
docker compose -p b751promo -f packages/backend-next/compose.test.yml down
```

[初回検証](verification.json) に入力と実行ログの SHA-256 を記録した。近傍単体 59 件、実 HTTP/PG/Redis および migration/schema 66 件（新規 9 件を含む）、`promo/read` の固定 source 14 件、sync・build・typecheck・shipping が PASS。初回の比較では本家の非同期 helper を同期スタブで置いたため 6 件が失敗し、スタブを修正して同じ条件で再実行した。

CHANGELOG 候補：新バックエンドでインスタンスの固定ユーザー一覧を取得できるようにした。

[レビュー後の検証](review-verification.json) は HTTP 停止と残存照会の回帰試験を含む。修正前は他のアカウント照会が残る間に停止処理が完了し、新規回帰試験 1 件が失敗した。修正後は残る照会を解放するまで停止を待ち、その後 HTTP 500 と停止完了を確認した。
