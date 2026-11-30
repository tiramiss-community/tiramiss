# Page likes と一覧（#421）

固定本家 `8e07cf085adf7009583d234a208e30436f020e26` の `pages/like`・`unlike`・`featured`、`i/pages`・`page-likes`、`users/pages` と PageLike 表示を通常 HTTP に接続する。既存 Page reader・共通ページング・PageLike Entity を再利用し、新しい migration・通知・queue は追加しない。親 #191、全体 #114 は未完了。

## 比較の入力と実測

`corpus.json` の62ケースを `source-probe.mjs` が固定本家の完全な endpoint、QueryService、Page/PageLike/DriveFile EntityService、IdService の実コードへ渡す。TypeScript を transpile し、Nest decorator と Endpoint constructor の登録だけを置換する。Repository と QueryBuilder は専用実 PostgreSQL を使う。UserLite は `{ id, username }` の identity double、fixture の添付は空。`observations.json` は corpus hash、本家 git blob/hash、meta/schema、応答・Like行・全Page件数・非待機更新の失敗件数を保持する。

新実装は実際の listening HTTP、既存 native/app 認証、専用 PG/Redis、通常 composition を使い、同じ62ケースと保存後の再読取・資格の2試験、計64件で比較する。本文の UserLite は identity だけを正規化し、Pageの全公開フィールド、`isLiked` の省略と値、PageLikeのIDとページを比較する。実 App 行に permission を持つ token と、逆の permission 配置による拒否も確認する。全 UserLite の独立比較や本家 full Nest HTTP を測定したとは扱わない。

- like/unlike: 自分のPage、未知Page、重複、未like解除、非公開Page、保存失敗、件数更新失敗。Like行確定後の再 show/list/unlike と通知不変。
- 同時like: 明示的な read barrier を本家 exists と新実装 findLike に置き、同一ユーザーは成功1件＋一意制約による500、異なる2ユーザーは2件成功を実PGで比較する。所有者のlikeが業務エラーで早期終了しても、待機側を解除して原因付き結果を比較する。並行unlikeは固定本家と同じく同一行を読んだ両要求が成功し、削除0件の要求も減算するため、初期1件なら0行・件数-1になる。一般的な全競合順序の保証ではない。
- 一覧: featured は public・正の件数・件数降順・上限10。own は非公開を含み、user は public のみ。未知ユーザーは空配列。Like行のIDによるページングと、Page IDによるページングを区別する。
- IDの排他的境界と、日時から生成したIDに対する排他的境界、両境界、ID優先、時刻0、limit、余剰userIdによる本人選択の非変更を比較する。
- `i/pages` と `users/pages` は閲覧者をpackへ渡さず `isLiked` を省略する。featured と page-likes は渡す。
- 固定本家 `ApiCallService.ts` の資格→凍結→移行済み→scope→入力の順序と、移行済みの permission エラー（HTTP 403）を新HTTPで確認する。資格必須の一覧には移行済み拒否を追加しない。

## 保持した境界と差異

本家はLike行保存を待ち、その後に独立した件数更新を非待機で開始する。transaction化・並行likeのエラー変換・件数失敗時の行rollbackは追加しない。成功HTTPは件数更新の完了を保証しない。件数更新失敗時も行の変更が残る。[UF-024](../../../backend-next/upstream-findings/packages/backend/src/server/api/endpoints/pages/like.md)を参照する。

新実装は非待機の失敗を `page.count-update-failed` へ診断し、通常HTTP終了時に開始済み処理を待つ。診断自体のthrowも吸収する。これは既存 Page content 書戻しと同種の終了管理上の差異であり、件数の原子性・retry・復旧保証を強めない。本家の未処理rejectionはprobe内だけで捕捉する。

Page CRUD・page-push・Play・Gallery、全コンテンツの閲覧者比較 #427 は今回の範囲外。既存 `page-read` の過去receiptは保持し、既存Page表示の近傍試験を再実行する。

## 再実行

Node/pnpm はrepo指定版。先に `pnpm install --frozen-lockfile --filter backend-next...` と `pnpm --filter backend-next... build` を実行する。

```sh
BACKEND_NEXT_TEST_DB_PORT=55441 BACKEND_NEXT_TEST_REDIS_PORT=56391 docker compose -p tira-421 -f packages/backend-next/compose.test.yml up -d --wait postgres redis
BACKEND_NEXT_TEST_DB_PORT=55441 BACKEND_NEXT_TEST_REDIS_PORT=56391 BACKEND_NEXT_UPSTREAM_PATH=/path/to/pinned-upstream pnpm --filter backend-next test:integration test/integration/page-likes.test.ts test/integration/page-read.test.ts
pnpm --filter backend-next test test/unit/page
node --test scripts/page-likes-contract.test.mjs scripts/page-read-contract.test.mjs
```

通常CIは記録済み観測を利用する。本家checkoutを指定すると、同じ専用DBで本家実コードを再実行し、保存済み観測の全体一致も検証する。観測を意図的に作り直す時だけ `PAGE_LIKES_WRITE_OBSERVATIONS=1` を併用する。移植結果の期待値へ本家の出力を手編集しない。

検証のコマンド、終了値、入力hash、ログは `verification.json` と `logs/` に保持する。R2/R3の失敗はfixtureの不足・assertionの修正履歴として別ログに残し、R4/R5や最終測定へ付け替えない。

意図的に観測を再生成した場合は、変更した入力・source probe・新しいobservationsのハッシュを再測定ログとともに `verification.json` へ記録し、契約テストを再実行する。通常の読み取り専用再実行ではreceiptを更新しない。過去の測定結果は過去のrevisionと生ログへ結び付け、生成し直した値へ付け替えない。
