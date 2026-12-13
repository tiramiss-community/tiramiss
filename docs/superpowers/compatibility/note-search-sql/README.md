# SQL 投稿全文検索とタグ検索 #497

通常 HTTP の `POST /api/notes/search` と `POST /api/notes/search-by-tag` は、移行済みの PostgreSQL の投稿を読み、閲覧者向けの共通 Note パッカーで応答する。全文検索では `canSearchNotes` を評価する。ゲストにはインスタンスの基本ポリシーを適用し、認証済みの呼び出しでは管理者・root にも同じ Role ポリシーを適用する。タグ検索はこのポリシーを参照しない。両入口とも有効な任意資格を受け付ける。

| 項目 | 動作 |
| --- | --- |
| 全文検索の provider | 未指定と `sqlLike` は `LOWER(note.text) LIKE` の部分一致。大文字小文字を区別せず、`%`、`_`、バックスラッシュをエスケープする。`sqlPgroonga` は `note.text &@~ :query` を使う。未知の provider は認可後に空配列を返す。Meilisearch 全文検索の経路は #498 で追加する。 |
| 全文検索の条件 | user が指定されていれば channel より優先する。host の `.` はローカルを表す。日付範囲は開始 −1 ms・終了 +1 ms を ID 化した排他的境界。CW は検索対象外で、`offset` は入力として許容するが結果をずらさない。 |
| タグ | NFKC と小文字化で正規化し、`tag` があれば `query` より優先する。複合クエリは内側を AND、外側を OR とする。返信・Renote・添付・投票で絞り込める。固定本家の文字ガードが拒否する場合は HTTP 500。 |
| ページ | ID の境界は排他的で、`since` のみは ID 昇順、その他は降順。全文検索は各境界について ID、日付の順に採用する。タグは ID 境界が一つでもあれば日付境界を使わない。既定の limit は10、最大100。 |
| 公開条件 | ゲストの UGC 設定と公開範囲を適用する。認証済みの閲覧者には自身の投稿・指定宛先・メンション・フォロワー限定の公開条件を適用する。共通検索候補から停止済み・ブロック済みホスト・被ブロック・ミュートを除外し、返信や引用の関係も確認する。除外してから limit を適用する。 |

## 承認済みのタグ複合クエリの差異

固定本家の TypeORM では各タグの `:tag` が上書きされ、最終タグの条件で結果が決まる。ユーザー承認に従い、新実装は OR グループごとに異なるパラメーターへタグ配列をバインドし、配列包含で全タグを照合する。例えば `[['gamma'], ['alpha', 'beta']]` は本家で `beta` と `alpha/beta` の投稿を返し、新実装では `gamma` と `alpha/beta` の投稿を返す。両方を実 PostgreSQL で比較した。

## 比較範囲

比較コードは upstream `8e07cf085adf7009583d234a208e30436f020e26` から Endpoint、Ajv スキーマ、API エラー処理、SearchService、QueryService、Role ポリシー評価を読み込み、[固定入力の SHA-256](source-inputs.json) を照合する。固定本家側は別の DB に同じ fixture を投入し、トークン照合済みの User と packMany が受け取った投稿 ID を比較する。ロール割当の取得と ID 生成は試験用の窓口を使う。新実装は通常 composition の listening HTTP、実トークン、実 PG/Redis で、応答の順序と代表的な Note 本文・入れ子を確認する。DB failure では HTTP のエラーコードを比較し、検索による Note 行の変更がないことを確認する。固定本家の全 HTTP サーバー・パッカー出力全体、Meta と Role のキャッシュ鮮度、PGroonga インデックスの実行計画は測定範囲外。

PGroonga は試験用 DB では明示的に extension とインデックスを作成する。製品で `sqlPgroonga` を選ぶ場合も DB に PGroonga extension が必要。extension がない場合は PostgreSQL の演算子エラーを API の内部エラーとして返す。検索 API は既存のスキーマを読み、索引 producer の動作を引き継ぐ。Meilisearch の検索結果解決は #498、再構築は #132/#133、親領域全体は #186 で追跡する。

## 実測

実装・テスト revision `3046106084f5aed4e40b76dd44e2cd1790024ba6` で、上流同期チェック・依存順ビルド・型検査・shipping、近傍単体356件が PASS。通常 PostgreSQL 18.6 の統合64件のうち、検索18件で固定本家70観測を照合した。PGroonga 4.1.1 / PostgreSQL 18.7 の専用環境では検索18件で固定本家77観測を照合した。複合タグの両環境 ID 23–25 に承認済みの差異がある。同じ入力を両 DB 環境で実行した観測を含む。[通常 PostgreSQL](pg-observations.json)・[PGroonga](pgroonga-observations.json)・[検証入力の記録](evidence.json)

最初の比較実行では試験 fixture のトークン長と投票の必須列でセットアップが止まった。fixture 修正後の両環境で検索を実行した。build と型検査の並行実行では Reversi の型生成中に型検査が失敗し、依存順 build の完了後に型検査が通った。追加ルートに合わせて composition の経路一覧を更新し、近傍単体を再実行した。

## 再実行

通常の統合テストは固定本家 Git オブジェクトや PGroonga に依存せず、PostgreSQL で検索契約と extension 不在時の応答を検査する。固定本家との比較を有効にするには `BACKEND_NEXT_NOTE_SEARCH_SOURCE=1`、専用 PGroonga DB を使う場合は `BACKEND_NEXT_NOTE_SEARCH_PGROONGA=1` を指定する。観測 JSON を出力する場合は `BACKEND_NEXT_NOTE_SEARCH_OBSERVATIONS` に出力ファイルを指定する。

```sh
export BACKEND_NEXT_TEST_DB_PORT=57497 BACKEND_NEXT_TEST_REDIS_PORT=57498
cat >/tmp/backend-next-search-pgroonga.yml <<'YAML'
services:
  postgres:
    image: groonga/pgroonga:4.1.1-debian-18@sha256:ff2103db59bca325b5c82758d9a40dbd4df76ffa559d2beca4aef141ee2aed30
YAML
docker compose -p backend-next-search-sql -f packages/backend-next/compose.test.yml -f /tmp/backend-next-search-pgroonga.yml up -d --wait postgres redis
BACKEND_NEXT_NOTE_SEARCH_SOURCE=1 BACKEND_NEXT_NOTE_SEARCH_PGROONGA=1 \
  pnpm --filter backend-next test:integration test/integration/note-search-sql.test.ts
docker compose -p backend-next-search-sql -f packages/backend-next/compose.test.yml -f /tmp/backend-next-search-pgroonga.yml down
```
