# コンテンツ削除の監査ログ #550

固定本家は `8e07cf085adf7009583d234a208e30436f020e26`。新実装の基点は `c3693de95f7d6f16207d12e4a3a9948552cfc7ef`。親 #194 のうち、先行する #429・#423・#425・#340 が実装した削除 API から `moderation_log` への接続を確認した。比較は通常の認証・認可を通るリスニング HTTP と実 PostgreSQL・Redis、および固定本家の関数を用いた。

## 成功と拒否

| 操作 | 204 時の発行条件と保存する `info` | 不存在／無権限時の応答 |
| --- | --- | --- |
| `chat/rooms/delete` | 一般所有者の削除は発行なし。モデレーターは自分のルームを含めて `deleteChatRoom` を1行記録。`roomId` と、削除前に読み取った `room` の全保存列を比較。関連する `owner` は #429 で承認済みの `id`・`username`・`host` を厳密に比較 | どちらも `NO_SUCH_ROOM` |
| `flash/delete` | 本人の削除は発行なし。モデレーターが他人の Play を削除したときは `deleteFlash` を1行記録。`flashId`・`flashUserId`・`flashUserUsername`・削除前の `flash` 全体を比較 | `NO_SUCH_FLASH`／`ACCESS_DENIED` |
| `gallery/posts/delete` | 本人の削除は発行なし。モデレーターが他人の投稿を削除したときは `deleteGalleryPost` を1行記録。`postId`・`postUserId`・`postUserUsername`・削除前の `post` の全保存列を比較。保存済みの添付 ID の順序と欠損した参照も含む | `NO_SUCH_POST`／`ACCESS_DENIED` |
| `pages/delete` | 本人の削除は発行なし。モデレーターが他人のページを削除したときは `deletePage` を1行記録。`pageId`・`pageUserId`・`pageUserUsername`・ロック取得時の `page` 全体を比較 | `NO_SUCH_PAGE`／`ACCESS_DENIED` |

保存された各行の `userId` は削除を実行したアカウント。拒否はいずれも HTTP 400 で監査行が生じず、保存済みの削除対象が維持されることを各削除テストで確認した。保存された所有者の ID とユーザー名は4操作とも別の値を使い、実行者と区別して検査する。ルームは固定本家の実 PG と同じ所有者を使い、Gallery は固定 callback の作者照会にも同じユーザー名を渡した。Play と Page は既存の固定観測を再実行し、別値のケースは新実装の通常 HTTP と実 PG で個別に検査した。

## PostgreSQL 障害時の状態

| 注入した障害 | HTTP と確定済み状態 |
| --- | --- |
| 削除文の拒否（4操作） | 500。対象行、関連行または Page の参照件数を保持し、監査行は増えない。ルームでは削除前に実行した Redis の未読消去が反映される。固定本家のルーム削除にも同じトリガーを適用して照合した |
| 作者の削除後照会の失敗（Play・Gallery） | 500。コンテンツの削除は確定済みで監査なし。Gallery では Like の削除も確認した。Play は固定本家の `delete-fail-owner`、Gallery は固定 callback の owner lookup 障害と照合した |
| 非待機の監査 INSERT の拒否（ルーム・Play・Gallery） | 204。削除は確定し、失敗した監査行は保存されない。新実装の診断は、HTTP 終了処理と共通の `drainHttpAppWork` を呼んだ後に確認した。ルームと Gallery はイベント名と PostgreSQL エラーコード `P0001`、Play はイベント名を検査した |
| Page の参照件数更新または監査 INSERT の拒否 | 500。Page・件数・監査は同じトランザクションでロールバックする。固定本家は監査の別接続を待たず、件数失敗時には監査だけ残り得る。監査のみ失敗した場合は本家では Page の削除と件数更新が確定する。[#340 の比較と UF-002](../page-write/README.md#固定本家との差) |

固定本家のルームは削除後にもモデレーター資格を照会する。資格が処理中に変わるケースは #429 の比較範囲外で、今回も静的なロールで検証した。Redis パイプラインのコマンド単位の失敗時は、新実装では削除前に HTTP 500 となる既存の動作を確認した。[#429 の既知境界](../chat-rooms/README.md)

## 本家側と新実装側の証跡

- ルームは既存 fixture の実 endpoint と `ChatService` を実 PG・Redis で呼び出した。Role と監査の窓口はテスト用の実装を渡し、呼び出された actor・type・info を実 HTTP 側の保存行と比較した。[固定 fixture](../../../../packages/backend-next/test/fixtures/chat-rooms/manifest.json) · [実 DB テスト](../../../../packages/backend-next/test/integration/chat-rooms.test.ts)
- Play は固定 endpoint・`ModerationLogService.log` の実行結果を PG の行と照合した。固定側は Repository・Role・ID を明示したテスト用の実装で実行する。不存在、無権限、本人、他人の削除に加え、削除・作者照会・監査失敗を照合した。[本家観測](../flash/observations.json) · [実 DB テスト](../../../../packages/backend-next/test/integration/flash.test.ts)
- Gallery は固定 endpoint と新 UseCase に同じ入力と障害を与え、応答・削除の成否・監査の actor・type・info を比較した。固定側は Repository と Role をテスト用の実装で実行する。通常 HTTP 側では実 PG による保存、Like の CASCADE、失敗時の残存状態も確認した。[固定 callback 比較](../../../../packages/backend-next/test/unit/gallery/source.test.ts) · [実 DB テスト](../../../../packages/backend-next/test/integration/gallery.test.ts)
- Page は固定 `PageService`・`ModerationLogService.log`・endpoint を実 PG で再実行し、通常 HTTP の応答・保存済みの Page・参照件数・監査行と照合した。ロールや認証を含む本家の通常サーバー起動、キャッシュ鮮度は4操作とも比較範囲外。[固定本家の実 PG 観測](../page-write/observations.json) · [実 DB テスト](../../../../packages/backend-next/test/integration/page-write.test.ts)

## 再実行

専用 Compose `b745-550` の PG 55550、Redis 56550、pubsub 56551、Meilisearch 58550 を使用した。Node 26.4.0、pnpm 12.9.1。以下の環境変数は専用依存の起動とテスト実行に共通して指定する。`BACKEND_NEXT_UPSTREAM_PATH` は固定コミットの Git オブジェクトがある checkout を指定すると、Page の本家側を再実行する。

```sh
export BACKEND_NEXT_TEST_DB_PORT=55550 BACKEND_NEXT_TEST_REDIS_PORT=56550
export BACKEND_NEXT_TEST_PUBSUB_REDIS_PORT=56551 BACKEND_NEXT_TEST_MEILI_PORT=58550
docker compose -p b745-550 -f packages/backend-next/compose.test.yml up -d --wait
pnpm --filter backend-upstream sync:check
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/gallery/source.test.ts
pnpm --filter backend-next test:integration test/integration/chat-rooms.test.ts test/integration/flash.test.ts test/integration/gallery.test.ts test/integration/page-write.test.ts
node docs/superpowers/compatibility/flash/source-probe.mjs --check
node --test scripts/flash-contract.test.mjs scripts/page-write-contract.test.mjs
node scripts/check-shipping.mjs
docker compose -p b745-550 -f packages/backend-next/compose.test.yml down
```

通常 HTTP・PG・Redis の4ファイル101件（ルーム12、Play 39、Gallery 13、Page 37）、Gallery 固定 callback の17件、Play 固定 source の37ケースが成功した。ルーム8個と Gallery 6個の fixture は固定 Git オブジェクトのバイト列およびそれぞれの manifest SHA256 と照合した。Page の実行は固定 source から観測を再生成して既存 JSON と照合した。

#194 の残る監査ログは各子 Issue が所有する。ユーザー向けの挙動変更はない。
