# 利用者検索とタグ利用者一覧 #499

親 [#186](https://github.com/tiramiss-community/tiramiss/issues/186) の `users/search`、`users/search-by-username-and-host`、`hashtags/users` を通常 HTTP へ接続する。候補は既存 PostgreSQL の User・UserProfile・Following・Muting から読み、`UserLite` と #297 の `UserDetailed` 共通材料を再利用する。

## 固定本家で観測した契約

| 入口 | 選定・整列 | 入口ごとの除外 |
| --- | --- | --- |
| `users/search` | trim 後の表示名部分一致、単独 `@` 付きなら username 前方一致、ローカル username 形式なら username 部分一致。名前の結果が `limit` 未満の場合だけ、自己紹介を別ページとして連結する。両ページとも最終活動時刻の降順、NULL は最後。 | 凍結済み対象、30 日以上更新されていない対象、閲覧者のミュート行が残る対象を除外する。最終活動時刻 NULL は含む。名前は User.host、自己紹介は UserProfile.userHost で origin を判定する。root はポリシー評価を省き、その他のログイン済み閲覧者はポリシーを評価して、`canSearchUsers` または管理者資格で通過する。 |
| `users/search-by-username-and-host` | username と host は大文字小文字を区別しない前方一致。trim はなく、設定の hostname と `.` はローカルを指す。既定は `limit: 10`、`detail: true`。候補内は usernameLower 昇順。ログイン済みでは follow 済み active → follow 済み inactive → 未 follow active → 未 follow inactive、匿名では active → inactive の順に候補枠を割り当てる。 | 凍結済み対象を除外する。ログイン済みでは NULL 時刻を持つ follow 済み対象は inactive、NULL 時刻を持つ未 follow 対象は除外。匿名では NULL 時刻も active。ミュートによる候補除外はこの入口では行わない。 |
| `hashtags/users` | NFKC と小文字化したタグで User.tags を照合する。既定は `origin: local` と `state: all`。ID・フォロワー数・最終活動時刻の 3 列に `+` 降順、`-` 昇順を選べる。 | 凍結済み対象を除外する。`state: alive` は 5 日より新しい最終活動時刻を持つ対象に限る。User.host で origin を判定する。常に `UserDetailed` を返す。 |

名前と自己紹介では同じ offset と limit を独立して使う。固定本家と同じく、両方に一致した利用者 ID は重複し、応答の総件数は limit を超え得る。補完検索の応答は候補選定後の `findBy` 順であり、HTTP 応答の順位順は保証されない。タグのページの同順位に追加の順序は設けない。負の offset は PostgreSQL の `2201X` となり、HTTP 500 で返る。タグの入力ガードは固定本家から引き継ぎ、SQL には引き続き値をバインドする。

## 匿名検索の承認済み差異

固定本家の `users/search` は入力検証前の role policy 判定で `null.id` を参照し、匿名の呼び出しに HTTP 500 と例外メッセージを返す。2026-12-13 のユーザー承認に基づき、新実装は入力検証前に共通の HTTP 401 `CREDENTIAL_REQUIRED` と `WWW-Authenticate: Bearer realm="Misskey"` を返す。固定本家の500と新実装の401を同じ入力で比較した。無効なトークンは既存の `AUTHENTICATION_FAILED` を返す。[匿名呼び出しの検証記録](credential-evidence.json)

補完検索・タグ一覧は匿名でも利用できる。全入口で検索候補の凍結済み対象を除外する。認証済みの閲覧者は、固定本家同様に凍結済みでも各入口の可視性とポリシーに従って利用できる。実 App の scope 空のトークンと MiAuth 形式の scope 空のトークンを通常 HTTP で確認した。

## 管理者のポリシー評価順

非 root 管理者でも、保存済みポリシーをすべて評価してから管理者資格を使う。不正な `uploadableFileTypes: 42` を保存したケースで、該当候補がなくても非 root 管理者の要求は HTTP 500 になる。root はポリシー評価を経ず空配列を返す。この2件を固定本家の認可・ポリシー評価と実 PostgreSQL の通常 HTTP で照合した。[実装コミット `a6ff0a5ca85b8334b4770a9373f3b021fa1e3ee7` の追補検証記録](role-gate-evidence.json)

ポリシー評価や認可用の DB 読取が endpoint 処理前に例外を出した場合、固定本家は例外のメッセージだけを返す。新実装は共通の `INTERNAL_ERROR` と診断情報を返す。HTTP 500 と検索処理へ進まないことはポリシー評価失敗で比較した。DB 読取障害の本文差はエラー経路のコードから確認した。匿名呼び出しは上の承認済み差異に従い、共通の資格エラーを先に返す。

## 比較の再実行

[コーパス](corpus.json) は3入口の入力、User/Profile と関係の fixture を固定する。[source probe](source-probe.mjs) は固定 SHA `8e07cf085adf7009583d234a208e30436f020e26` からメソッド、endpoint callback、Ajv schema、共通 gate の前半とエラー送信を抽出し、実 TypeORM と専用 PostgreSQL で実行する。候補 ID の順序、重複、選んだ pack schema、エラーを [観測結果](observations.json) に保存する。source 比較では固定本家の `RoleService.getUserPolicies` も実行し、ロール取得・認証の結果と最終 pack の描画にはテスト用の実装を渡す。Nest 全体の listening HTTP 測定は範囲外である。

新実装の実 HTTP 比較では同入力の ID 順と選んだ pack schema を照合し、実トークン・実 role 割当で資格と role policy を検査する。本人と他者の description、他者に対する閲覧者の follow 表示、Bearer と本文の優先順、保存行の不変も確認する。初回60件の実測と共有入力の履歴は [初回の検証記録](evidence.json) と [共有入力の差分](predecessor.json) を参照する。初回の検証記録は実装コミット `3cba6f766d995c8f090bb476a4b8e807107f009b` の入力を指す。現行の共有入力の復元手順は [匿名呼び出し変更後の差分](credential-predecessor.json) に記録した。

```sh
export BACKEND_NEXT_TEST_DB_PORT=24991 BACKEND_NEXT_TEST_REDIS_PORT=24992
docker compose -p b751search -f packages/backend-next/compose.test.yml up -d --wait postgres redis
pnpm --filter backend-next... build
node docs/superpowers/compatibility/user-search/source-probe.mjs --check
pnpm --filter backend-next test test/unit/composition/http-app.test.ts
pnpm --filter backend-next test:integration test/integration/user-search.test.ts test/integration/user-detail.test.ts test/integration/hashtag-catalog.test.ts
docker compose -p b751search -f packages/backend-next/compose.test.yml down
```

本人の詳細表示で #297 の共通項目を返す。MeDetailed の本人専用フィールド全体は #338 の担当に残る。検索候補の作成や連合先アカウントの発見を新たに行う処理はなく、既存表示 reader の動作を引き継ぐ。hashtag trend #496 と親 #186 全体の進捗は個別に追跡する。
