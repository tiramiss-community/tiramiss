# Drive chart の保存済み履歴公開（#477 の限定範囲）

固定本家: `8e07cf085adf7009583d234a208e30436f020e26`。fork基準: `f479b45158`。

通常の `GET/POST /api/charts/drive` と `/api/charts/user/drive` を共有 chart reader へ接続する。既存の hour/day テーブルと列・数値精度・group 制約を維持し、migration を追加しない。全体 chart は local/remote の増減件数・KB値、利用者 chart は totalCount/totalSize と増減件数・KB値を返す。空期間で引き継ぐのは後者の totalCount/totalSize だけ。

#575 は、既存の6形式の YAML → 通常 HTTP フォルダ作成 → PG 再読取 → 新規 HTTP 読取の証拠が揃っている。残る通知移行 #442 と remote Note published 採用 #329 は未完了で、今回は変更しない。#477 は実ファイル追加 #284・削除 #286 と chart 更新/resync を残す。#478 の12系列の tick/clean・drive→notes→users の resync と job 登録も未完了。#477/#200/#138/#575/#114 を閉じず、投稿 partial と既存の正式な移植順を維持する。

## 比較方法

`source-probe.mjs` は固定 Git オブジェクトから二つの literal schema、endpoint constructor callback、Chart.getChart、dateUTC を実行する。時計と Repository は明示 double、TypeORM の検索条件を用いる。192件は2系列 × hour/day × offset 6種（null・0・-1・期間内・過去・未来）× limit 1/4 × 疎な履歴・空履歴・古い履歴・別利用者履歴。global の別利用者ケースは同じ非group履歴として扱う。`inputs` に参照ファイルの SHA-256 を保持する。本家 full server/PG を測定した意味ではない。

新実装の単体で同じ192件を比較し、結合試験では inherited migrations を適用した専用 PG と実 Redis、通常の composition と127.0.0.1の listening HTTPへ同じ192件を通す。各読取の前後で Repository の行が変わらず、全件後も public.migrations が変わらないことを確認する。これは保存済み chart 履歴の利用証明であり、Drive操作からの集計更新を証明しない。

GET数値cast、POSTでの数値文字列拒否、span/limit/userId、未知利用者、匿名/有効token/無効token、公開GETの1時間cacheとPOST/認証GETのprivate cacheも確認する。offset=-1の dateUTC 例外は既存本家と同じ500へ通す。

## 再現と実測（2026-12-04）

固定本家オブジェクトが無い場合は先に取得する。

```sh
git fetch --no-tags https://github.com/misskey-dev/misskey.git 8e07cf085adf7009583d234a208e30436f020e26
pnpm install --frozen-lockfile --filter backend-next...
node docs/superpowers/compatibility/drive-charts/source-probe.mjs --check
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/chart test/unit/composition/http-app.test.ts
BACKEND_NEXT_TEST_DB_PORT=59477 BACKEND_NEXT_TEST_REDIS_PORT=59478 \
  docker compose -p drive-chart-477 -f packages/backend-next/compose.test.yml up -d --wait postgres redis
BACKEND_NEXT_TEST_DB_PORT=59477 BACKEND_NEXT_TEST_REDIS_PORT=59478 \
  pnpm --filter backend-next test:integration test/integration/drive-charts.test.ts test/integration/note-charts.test.ts test/integration/users-charts.test.ts
node --test scripts/*-contract*.test.mjs
node scripts/check-shipping.mjs --base origin/develop
```

初回の新単体は192件中160失敗で、旧readerがNoteのキーを返すことを確認した。修正後の近傍 chart 単体は227件成功。通常HTTPのcompositionが期待するroute一覧へ2入口を追加し、compositionを含む254件も成功した。実HTTP/PGの3件（内192比較）と近傍を合わせた18件/3files、build/typecheckは成功した。有効tokenの追加fixtureは初回17文字で既存char(16)の準備時エラーになったため16文字へ直し、実HTTP/PG3件を再実行して成功した。pgの既存並行query deprecation warningは残る。

過去の入力hashを更新せず、`compatibility-predecessor.json` と共通の `scripts/compatibility-inputs/` で今回の正確な差分だけを基準バイトへ投影する。新contractは各入力の正確な復元と未知の追記がそのまま残ることを確認する。初回root検証中にcompositionのroute期待値を編集したため、その未登録のhash変更で159件が失敗した。変更を固定し、そのtestも投影へ含めて再実行する。過去のreceipt、測定件数、source observationsは書き換えていない。

独立レビューは実装 `4566812367a1fadf155a24013d43cf75926f59b4` にブロッカーなし。別の専用環境でsource192・単体192・実HTTP/PG18件（内192比較）・predecessor7件・changed-file lintを実行し成功した。通常のPR #696をdevelop向けに公開した。
