# アンテナ閲覧と候補除去 #493

所有者向けの `POST /api/antennas/notes` と `POST /api/antennas/remove-note` を通常 HTTP に接続した。閲覧は `read:account`、候補除去は `write:account` を使う。候補除去は移行済みアカウントを拒否する。所有外・欠落・削除済みのアンテナには同じ `NO_SUCH_ANTENNA` を返す。

- 閲覧は Redis の候補を排他的なカーソルで選ぶ。境界ごとに ID を日付より優先し、since のみ昇順にする。候補を `limit` 件に切ってから PostgreSQL で欠落、可視性、凍結、ユーザーとインスタンスのミュート、相手からのブロック、期限内のチャンネルミュートを判定する。欠落と重複で空きが出ても補充しない。Renote ミュートとアンテナのセンシティブ除外設定はこの読み取りでは適用しない。
- 候補除去は Redis の同一 ID を先頭側から 1 件除去する。候補がすでに存在しない場合も 204。PostgreSQL の Note は保持する。
- 閲覧は空の Redis リストや Redis 読み取りエラーでも活動更新を開始する。候補除去は活動日時を更新しない。活動更新は HTTP 応答と独立して進み、通常停止時は進行中の保存と通知を待つ。

## 承認済みの通知差異

固定本家は読み取ったアンテナ行全体の保存を非同期に開始し、休眠からの復帰通知を保存の成否に先立って送る。新実装は行をロックし、活動列だけを更新する。これにより同時に保存された設定が残り、後から確定した閲覧で `lastUsedAt` が逆行しない。休眠からの復帰を確定した場合だけ、保存成功後に活動更新の確定時点の設定を含む `antennaUpdated` を Redis に発行する。活動保存の失敗は診断へ記録し、受理した閲覧結果は維持する。既存の Redis Pub/Sub に配送再試行や順序保証は追加していない。後続の設定変更・削除の通知が先に届くと、受信側が古い設定を保持する場合がある。

## 比較結果

固定本家 `8e07cf085adf7009583d234a208e30436f020e26` の 2 endpoint、FanoutTimelineService、ChannelMutingService.list と、既存の比較 fixture の QueryService、NoteEntityService.packMany を実行した。専用 PostgreSQL・Redis を使う比較用 HTTP と通常 HTTP を loopback で待ち受け、同じ DB・Redis に対して順に呼んだ。固定側の HTTP 認証・入力、ユーザー詳細や絵文字等は比較用アダプターでつなぎ、本家サーバー全体の代わりに選択順と Note・参照・反応の射影を照合した。固定側の内部通知は呼び出しを記録し、新実装は実 Redis の受信と既存投稿 producer への反映を確認した。

新規結合 11 件、#314・producer・関連ノートを含む結合 4 ファイル 93 件、近傍単体 4 ファイル 223 件が PASS。Redis コマンド失敗は `WRONGTYPE` で、活動保存の失敗は PostgreSQL の CHECK 制約で注入した。新実装の通常認証、個別スコープ、停止時の関連処理待機、並行設定保存中の活動更新、保存拒否後の通知抑止を検証した。型検査・ビルド・shipping も PASS。PG driver の既存 deprecation warning を観測した。

固定本家の認証サーバー全体、エラーの内部診断、すべての Note 表現、replica 遅延、Redis 全停止と再接続時の挙動は未測定。投稿の描画は既存の D7 参照上限と同時更新時の材料共有を引き継ぐ。Note 削除・WS・Redis 再構築は各既存の担当範囲に従う。[測定対象と入力ハッシュ](evidence.json)・[共通描画の比較](../related-notes/README.md)

## 再実行

```sh
export BACKEND_NEXT_TEST_DB_PORT=15493 BACKEND_NEXT_TEST_REDIS_PORT=16493
docker compose -p backend-next-493 -f packages/backend-next/compose.test.yml up -d --wait postgres redis
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/composition/http-app.test.ts test/unit/antenna/management.test.ts test/unit/note/antennas.test.ts test/unit/note/antenna-lifecycle.test.ts
pnpm --filter backend-next test:integration test/integration/antenna-read.test.ts test/integration/related-notes.test.ts test/integration/antenna-management.test.ts test/integration/note-antennas.test.ts
node --test scripts/antenna-read-contract.test.mjs
node scripts/backend-contract-inventory.mjs --check
node scripts/check-shipping.mjs --base 5c3943e075
docker compose -p backend-next-493 -f packages/backend-next/compose.test.yml down
```

## カーソル境界のレビュー追補

同一ミリ秒に通常の `notes/create` で作成した AIDX Note と、同じ接頭辞でカウンターが最大の候補を置いた。日付の `untilDate` は作成済み Note のみを返し、`sinceDate` はカウンターが最大の候補のみを返す。同じミリ秒にアンテナ側のカーソルが生成されても、投稿側と同じプロセスのノード ID・連番を参照する。固定本家の AID と AIDX はそれぞれ独立したプロセス内カウンターを使う。別々の codec の生成を交互に実行する単体検証で、方式ごとの連番と AIDX のノード ID 共有を確認した。[固定本家 AID](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/misc/id/aid.ts)・[固定本家 AIDX](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/misc/id/aidx.ts)

日付は所有アンテナの照会前に ID へ変換する。ULID が表現できない負日付と削除済みアンテナを同時に指定すると、固定本家・新実装とも内部エラーになる。同じ境界に ID も指定すると日付の変換が不要になり、両方ともアンテナ不存在を返す。

追補では新規アンテナ結合13件を含む5ファイル101件、ID codec とアンテナ近傍の単体7ファイル382件を確認した。固定本家 ID probe 138ケースの再採取、ビルド、型検査、shipping も PASS。[追補の入力ハッシュ](cursor-evidence.json)

## 活動更新のトランザクション追補

閲覧の UseCase が共有の `TransactionRunner` で所有行をロックし、活動列を更新する。休眠から復帰した場合にだけ、トランザクションの正常終了後にその更新時点のスナップショットを発行する。HTTP の組み立ては非同期処理を終了待機へ登録し、失敗を診断へ記録する。

PostgreSQL の遅延制約トリガーで COMMIT を拒否し、活動列がロールバックされ、Redis に復帰通知が出ず、閲覧が 200 を返すことを確認した。並行設定更新と休眠復帰、通常の候補取得・除去、既存 producer の追試を含む結合3ファイル75件、近傍単体4ファイル223件、型検査、ビルド、shipping が PASS。[追補の測定入力](activity-transaction-evidence.json)
