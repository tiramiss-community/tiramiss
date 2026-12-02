# Play like・検索・一覧 #424

固定本家 `8e07cf085adf7009583d234a208e30436f020e26`、実装基点 `161e8bb8f7`。親 #191 / 全体 #114。#423 の Flash 保存・表示と既存 #305 のページングを利用し、通常 HTTP に `flash/like`・`unlike`・`featured`・`my`・`my-likes`・`search` と `users/flashs` を接続した。既存 Entity・migration・旧 backend は変更しない。

featured は public・likedCount > 0 を count / updatedAt / ID の降順で返し、offset / limit を適用する。search と users/flashs は public 限定、my と my-likes は private も含む。my と users/flashs は本家同様に viewer を pack へ渡さず `isLiked` を省略する。my-likes は Flash ID でなく like ID でページングし、`{ id, flash }` を返す。未知ユーザー一覧は空配列となる。通知は追加しない。

like は本人の Play を拒否し、private への like は拒否しない。保存完了後に非待機で count の更新を開始する。unlike も削除後に非待機で減算する。featured / search / my / users の packMany 経路は、Meta・重複を除いた作者・Role・絵文字・いいね状態を一括取得してから純粋な表示へ渡す。my-likes は固定版の packMany → 個別 pack の境界を維持する。実 SQL 計測では1件と100件の材料取得が同じ8問い合わせ以内であり、通常 HTTP の featured でも件数で増加しないことを検査する。

通常の再操作は ALREADY_LIKED / NOT_LIKED。保存・削除失敗時は count を変更しない。count 更新失敗でも like の保存・削除は既に確定しており、巻き戻し・自動再試行は行わない。診断し終了時に開始済み処理を待つ点は本家との差異で、既存の非待機監査と同じ運用境界を使う。count と like を原子的にする独自 transaction は追加しない。

## 検索の固定版の挙動

固定版のループは各語の条件を AND で追加する一方、TypeORM の名前付きパラメーター `:search` を再利用する。実 PG では後の語が前の語を上書きするため `absent Beta` も Beta の行を返す。新実装はこの挙動を保持した。[UF-027](../../../backend-next/upstream-findings/packages/backend/src/core/FlashService.md) に根拠を記録した。LIKE の `%` / `_` / `\` は literal として検索し、trim 後の通常の空白で分割する。空文字は入力エラー、空白だけは全件に一致する。my-likes の search は省略・null も許す。

## 検証と限界

`test/helpers/pinned-flash.ts` は固定 Git object から7 endpoint の callback / schema / metadata、FlashService の featured / search / myLikes、QueryService.makePaginationQuery、sqlLikeEscape、Flash / FlashLike pack / packMany の本体を AST で抽出して実行する。12 ソース全体の SHA256 を `source-manifest.json` に固定し、単体テストが照合する。これらを実 TypeORM・実 PG の同一 fixture に接続し、新実装の通常 listening HTTP・実トークンの応答、保存結果・count を比較する。source が開始した count Promise は repository の呼出し位置で捕捉し、測定側だけが完了を待つ。

一覧比較は query / 空語 / 順序 / escape / public/private / isLiked / like-ID / exclusive cursor / date・ID優先 / offset・同点順位 / 不正入力を扱う。別の実 HTTP ケースで scope・凍結・移行済みの順序、DB trigger による insert / delete / count 更新失敗を検査する。実装側の UserLite は既存 reader を利用する。source の UserLite と ID parse は明示した double であり、UserLite 内容を除いた Flash 応答を比較する。ID/date cursor の比較は generator の乱数 suffix に依存しない境界を選び、ID generator 自体の一致は主張しない。

本家 full Nest HTTP・Role cache・全 UserLite・同時 like/unlike の race・レプリカ遅延の一致は未測定。既存 #423 の CRUD receipt は書き換えず、今回の composition 差だけを有限な shared component に記録する。親 #191 の他 content / HTML / 全体 #114 の完成を意味しない。

## 再実行

Node v26.13.1 / pnpm 12.9.1、専用 Compose `tira-flash-424`、PG25424 / Redis26424 を使った。共有 `misskey-infra` は使わない。

```sh
pnpm install --offline --frozen-lockfile --filter backend-next...
BACKEND_NEXT_TEST_DB_PORT=25424 BACKEND_NEXT_TEST_REDIS_PORT=26424 docker compose -p tira-flash-424 -f packages/backend-next/compose.test.yml up -d --wait postgres redis
pnpm --filter backend-upstream sync:check
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/flash
BACKEND_NEXT_TEST_DB_PORT=25424 BACKEND_NEXT_TEST_REDIS_PORT=26424 pnpm --filter backend-next test:integration test/integration/flash-lists.test.ts test/integration/flash.test.ts
node --test scripts/flash-contract.test.mjs scripts/flash-lists-contract.test.mjs
node scripts/backend-contract-inventory.mjs --check
node scripts/check-shipping.mjs --base 161e8bb8f7
```

成功ログと入力 hash は `verification.json` に固定する。初回の2件の語順差の失敗ログも保存し、成功測定へ付け替えない。管理対象の既存 manifest / receipt を更新して過去の実測を今回へ付け替えることはしない。

CHANGELOG 候補: backend-next に Play のいいね・検索・一覧を追加。

## PR #670 CI: HTTP 経路一覧の期待値

HTTP composition テストの明示一覧に7経路が欠け、期待122に対して実登録129で失敗した。既存 flash/show 行の次へ新しい1行を挿入し、管理招待・favorites の既存行には触れない。単独 composition 19件、固定結合 head `1da8a3d07a` に同じ変更を適用した独立 checkout の composition 19件 / root contract 18件が成功した。

このテストも過去 receipt の入力なので、固定 `161e8bb8f7`・favorites 併用 `5d758a69f9`・favorites と管理招待併用 `1da8a3d07a` の exact bytes から7経路の挿入だけを戻す有限な projection を登録した。各遷移の元 hash、挿入経路、再構成後 hash と未知の drift 拒否を新しい3件の契約テストで検査する。Flash / 管理招待 / favorites のテスト差分を6順序で三方向マージし、すべて結合試験と同じ bytes になることも確認した。この順序検査はテストファイルの範囲で、リポジトリ全体の6順序実行ではない。

[今回の実行・入力・ログ](composition-verification.json)は別記録とし、既存 `verification.json` の実装測定・件数・ログは変更しない。通常 API の実装を変えた修正ではない。
