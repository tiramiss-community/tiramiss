# 管理絵文字の属性一括変更（#538）

親 #194、全体 #114。#519 の管理絵文字と公開反映を使用する。比較した本家は `8e07cf085adf7009583d234a208e30436f020e26`。新実装の作業基準は `138ed5323da15f124ea50ca5fad39d10ebd8d377`。

| API（`admin/emoji/`） | 保存と失敗の境界 |
| --- | --- |
| `add-aliases-bulk` | 保存済み alias と入力を連結し、先に出現した文字列を残して重複を除く。絵文字ごとに更新し、後続行の更新に失敗すると先に保存した行が残る。 |
| `remove-aliases-bulk` | 指定文字列を全て除き、残る alias の順序と重複を維持する。絵文字ごとの更新と途中失敗の境界は追加と同じ。 |
| `set-aliases-bulk` | 入力の順序と重複を維持して置換する。一つの UPDATE 文で保存し、文が失敗するとその文の更新は全てロールバックされる。 |
| `set-category-bulk`、`set-license-bulk` | 省略と明示的な null は解除、空文字は空文字として保存する。一つの UPDATE 文で保存する。 |

認証、スコープ `write:admin:emoji`、実効ロールポリシー `canManageCustomEmojis` を入力検証より先に評価する。ID でローカル・リモートの両方を指定でき、更新した行には `updatedAt` を設定する。

保存完了後に local キャッシュのリフレッシュを開始し、指定 ID を再取得して `emojiUpdated` を組み立てる。イベントは入力順で重複を含む。空配列もリフレッシュして空イベントを配信し、成功時は HTTP 204。不在 ID がある場合は再取得で HTTP 500 になり、保存とリフレッシュは残り、イベントは発行されない。DB 更新中に失敗した場合はリフレッシュとイベントの前で止まる。いずれの経路も監査ログは発行しない。リフレッシュと配信の非待機実行、失敗診断、HTTP 終了時の待機には #519 の経路を使用する。

## 比較方法

固定 endpoint のスキーマ・callback、`CustomEmojiService` の5メソッド、`EmojiEntityService` の detailed packer と認可 fragment を抽出して、独立した実 PostgreSQL で実行する。固定入力のハッシュは `packages/backend-next/test/fixtures/admin-emoji-mutations/manifest.json` と `packages/backend-next/test/fixtures/admin-emojis/manifest.json` にある。新実装は通常構成で listen し、実トークン・実 PostgreSQL と Redis、ゲスト WebSocket、監査テーブルを検証する。2行目の更新を拒否するトリガーで先に保存した行、キャッシュ・配信・ログの有無と再試行を確認する。両側の `updatedAt` は日時の存在を比較し、時刻の差分を正規化する。

本家フルサーバー上の HTTP・Redis・WebSocket、レプリカ遅延、同時に同じ絵文字を編集した場合の結果は未測定。コピーと ZIP インポートは #539 が扱う。

## 再現

```sh
export BACKEND_NEXT_TEST_DB_PORT=57538 BACKEND_NEXT_TEST_REDIS_PORT=58538 BACKEND_NEXT_TEST_PUBSUB_REDIS_PORT=58539
docker compose -p backend-next-wave-538 -f packages/backend-next/compose.test.yml up -d --wait postgres redis redis-pubsub
pnpm --filter backend-upstream sync:check
pnpm --filter backend-next... build
pnpm --filter backend-next typecheck
pnpm --filter backend-next test test/unit/emoji/admin.test.ts test/unit/actor-emoji-cache.test.ts test/unit/http/public-emojis-api.test.ts test/unit/composition/http-app.test.ts
pnpm --filter backend-next test:integration test/integration/admin-emoji-mutations.test.ts test/integration/admin-emojis.test.ts test/integration/public-emojis.test.ts test/integration/actor-emoji-cache.test.ts test/integration/actor-emoji-cache-batch.test.ts
node --test scripts/backend-contract-inventory.test.mjs scripts/admin-emojis-contract.test.mjs scripts/public-emojis-contract.test.mjs scripts/actor-emoji-cache-evidence.test.mjs
node scripts/backend-contract-inventory.mjs --check
node scripts/check-shipping.mjs --base 138ed5323da15f124ea50ca5fad39d10ebd8d377
docker compose -p backend-next-wave-538 -f packages/backend-next/compose.test.yml down
```

Node.js 26.4.0、pnpm 12.9.1 で単体44件、追加比較31件を含む結合207件が PASS。初回の比較は、キャッシュの公開 reader が提供する項目を誤って期待した8件が失敗した。Redis の保存内容と公開 reader が返すライセンス・更新時刻をそれぞれ検証するようテストを修正し、最終結果を採用した。

upstream 同期、build、型検査、比較台帳の生成確認、近傍の比較・台帳58件、shipping は PASS。既存 #537 の厳密な入力ハッシュを再現するため、変更前のバイト列を `compatibility-predecessor.json` に記録した。
