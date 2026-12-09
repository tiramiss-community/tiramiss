# Gallery の like・一覧 #426

固定本家 `8e07cf085adf7009583d234a208e30436f020e26`、新実装の基点 `c3e5797b6d`。親 #191 / 全体 #114。#425 の Gallery 表示と #305 の pagination を利用し、like・unlike・featured・popular・posts・i/gallery/likes・i/gallery/posts・users/gallery/posts を通常 HTTP へ接続する。

like は自身の投稿と既存 like を拒否する。unlike は未 like を拒否する。Like 保存・削除後、投稿 ID の時刻から3日未満なら Redis ranking 更新を待ち、最後に likedCount の非待機更新を開始する。保存失敗では後続を開始せず、ranking の promise 拒否では Like 行の変更を保持して count を更新しない。Redis EXEC 内の個別 command error は固定版と同じく promise 拒否へ変換しない。count の失敗は診断し、Like の保存を巻き戻さず、開始済み処理を HTTP の終了時に待つ。通知や追加 transaction は設けない。

featured は2023-01-01 UTCを起点とする3日枠の当期・前期を読み、各枠の `ZRANGE 0 100 REV WITHSCORES` の ID を重複排除する。得点の再順位付けは行わない。30分のプロセス内 cache を保持し、返す前に ID 降順・untilId・limit を適用してから PG の IN query を実行する。存在しない ID を先に除いて穴を埋めず、最終 DB 順序も固定しない。popular は likedCount > 0、count 降順の最大10件で、追加の tie-break や期間条件を設けない。

posts・本人投稿・ユーザー投稿は Post ID、本人 like は Like ID でページングする。すべての一覧は認証済み viewer を pack に渡し、isLiked を返す。匿名では isLiked を省略する。本人 like は `{ id, post }`。作者・Role・emoji・添付・Like 材料を一覧全体で取得してから純粋な表示へ渡す。既存 show と同じ readNoteAuthors / renderDriveFile を利用し、1件と13件の材料取得の SQL 数が一定であることを確認する。

## 比較と検証

`test/fixtures/gallery-lists/manifest.json` は固定本家の12ファイル全体を SHA256 に結ぶ。ローカルの txt fixture から AST で8 endpoint の callback・schema・metadata、GalleryPost/GalleryLike の pack・packMany、QueryService.makePaginationQuery、FeaturedService のランキング処理を抽出して実行する。CI で本家 Git object を取得する必要はない。

実 TypeORM・PG・Redis を oracle と新実装の通常 listening HTTP へ接続し、一覧・ページ・匿名/閲覧者・エラー識別子・保存失敗・Like/count・ランキングの期間・TTL・cache を確認した。UserLite は oracle の明示 double として ID のみであり、比較時に user を除く。添付を含む show と batch hydration の応答材料一致を別に確認する。乱数 ID の末尾に結果が左右されない date 境界を使う。

本家 full Nest HTTP、UserLite/Role cache の鮮度、厳密な同時操作やレプリカ遅延は未測定。独自診断・終了時 drain は既存の運用境界を利用する。#427 の横断比較・HTML/OGP #196、親 #191/#114 全体は未完了。過去 #425 の receipt は今回の結果へ付け替えない。

初回成功測定は `verification-initial.json` と不変 revision `0eea814a00` に保持する。最終測定では空一覧で Like 材料を読まないこととコードの末尾空白を修正し、同じ56/24件・build/typecheckを再実行した。

Node 24.17.0 / pnpm 12.9.1。専用 Compose `gallery426`、PG55546 / Redis56546。本作業の通常単体56件・実HTTP/PG/Redis24件、build/typecheck/sync/shipping の成功ログ・入力 hash は verification.json に記録する。初回の composition 一覧順・oracle の型注釈の失敗ログは earlier に保持し、製品成功へ数えない。

```sh
BACKEND_NEXT_TEST_DB_PORT=55546 BACKEND_NEXT_TEST_REDIS_PORT=56546 docker compose -p gallery426 -f packages/backend-next/compose.test.yml up -d --wait postgres redis
pnpm --filter backend-upstream sync:check
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/gallery test/unit/composition/http-app.test.ts
BACKEND_NEXT_TEST_DB_PORT=55546 BACKEND_NEXT_TEST_REDIS_PORT=56546 pnpm --filter backend-next test:integration test/integration/gallery-lists.test.ts test/integration/gallery.test.ts
node --test scripts/gallery-lists-contract.test.mjs
node scripts/backend-contract-inventory.mjs --check
node scripts/check-shipping.mjs --base c3e5797b6d
```

CHANGELOG 候補: backend-next に Gallery のいいね・一覧を追加。

## レビュー追補

固定本家のランキング失敗は、like 行を保存済み・count 未加算、または unlike 行を削除済み・count 未減算という部分完了を残す。同じ要求の再試行は ALREADY_LIKED / NOT_LIKED となり、その再試行だけで count を補正する API はない。将来の再集計や保存契約の変更は別の仕様判断であり、この移植で回復保証を追加しない。

同じ行の同時 unlike も固定版は削除件数を見ずにランキングと count を減らす。実 PG の SHARE table lock によって2件の DELETE 待機を観測してから解放し、literal source と通常 HTTP の両方で削除件数 `[0,1]`、両要求成功、count とランキング `1→-1`、後続 retry の NOT_LIKED を確認した。[UF-038](../../../backend-next/upstream-findings/packages/backend/src/server/api/endpoints/gallery/posts/unlike.md)。原子的な削除・件数修復は追加していない。その他の競合やレプリカ遅延を測定した意味ではない。

CLI レビューの残りはテスト名の isLiked 契約、終了失敗時にも順序通り後続リソースを閉じる finally、上記部分完了の説明で対応する。レビュー後の証跡は review-verification.json、測定済みテストの元 bytes は review-component.json で復元する。既存の初回・最終 receipt は変更しない。
