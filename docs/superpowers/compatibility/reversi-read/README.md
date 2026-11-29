# Reversi read (#473)

固定本家 `8e07cf085adf7009583d234a208e30436f020e26` の `reversi/games`・`show-game`・`verify` を通常 HTTP へ接続する。親は #192、全体は #114。対局更新・招待・マッチング・WebSocket は対象外。

`games` は開始済みを ID 降順で返す。認証済みの `my: true` は本人がどちらかの参加者である未開始対局も含み、guest の `my: true` は公開一覧へ戻る。既存 #305 のページング計画を利用し、since のみは昇順、両境界は降順、ID は日時より優先する。参加者は閲覧者に紐付けない UserLite、winner は両参加者のどちらかである。

`show-game` と `verify` は Redis の `reversi:game:cache:<id>` を先に読む。キャッシュの日時と参加者日時を復元し、参加者スナップショットを使う。関係がない場合は ID から現在のユーザーを読む。DB から取得した対局は本家と同じ 1 時間 TTL で非待機保存し、ヒットでは TTL を延長しない。一覧は Redis の対局キャッシュを使わない。

CRC 一致は `{desynced:false}` のみで、UserLite・Meta を取得しない。不一致では詳細対局を返す。`show-game` の不存在は宣言済み `NO_SUCH_GAME`、`verify` の不存在は本家 `checkCrc` の通常 Error に由来する `INTERNAL_ERROR`。CRC 入力は文字列のみ、保存 CRC が null の場合は一致しない。3 API はすべて公開で scope 不要、凍結済みの認証済みユーザーも利用できる。無効トークンと GET は共通 gate が拒否する。

## 比較と再現

`source-probe.mjs` は固定 Git blob から endpoint callback / paramDef、`QueryService.makePaginationQuery`、`ReversiService.get/checkCrc/cacheGame`、ゲーム packer を抽出する。実 TypeORM / PostgreSQL / Redis で 33 ケースを観測し、全対局行の不変も検査する。日時 ID の parse/gen と UserLite の `{id,username,name}` は明示 double であり、本家 Nest HTTP サーバー全体の比較ではない。日時 cursor のテストは同じミリ秒の乱数 suffix に依存しない公開対局を選ぶ。

新実装の `test/integration/reversi-read.test.ts` は同じ 33 ケースを通常 listening HTTP / PG / Redis で照合する。UserLite は共通の既存材料 reader を再利用し、基本表示・キャッシュ参加者の名前と onlineStatus・日時の復元を追加検証する。UserLite 全フィールドの独立した本家比較はこの slice からは主張しない。追加の絵文字1ケースは固定 `CustomEmojiService` の parse/normalize/populate を実PGで実行し、Utility のASCII正規化とcacheだけを明示doubleにして、`name@別ホスト`・self host除外・publicUrl/originalUrl fallbackを比較する。追加 8 件で、空の絵文字参照では取得を省略し、指定された絵文字の名前/ホストだけを取得することと、DB/cache の取得優先、detached cache CRC 一致、TTL / 非待機書込失敗 / Redis読取失敗 / 不正 JSON、認証/GET、migration/schema と全保存行不変を確認する。

```sh
pnpm --filter backend-upstream sync:check
pnpm --filter backend-upstream test
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
BACKEND_NEXT_TEST_DB_PORT=57473 BACKEND_NEXT_TEST_REDIS_PORT=58473 node docs/superpowers/compatibility/reversi-read/source-probe.mjs --check
pnpm --filter backend-next test test/unit/reversi/read.test.ts test/unit/composition/http-app.test.ts test/unit/shared/pagination.test.ts
BACKEND_NEXT_TEST_DB_PORT=57473 BACKEND_NEXT_TEST_REDIS_PORT=58473 pnpm --filter backend-next test:integration test/integration/reversi-read.test.ts
node --test scripts/reversi-read-contract.test.mjs
node scripts/check-shipping.mjs --base f16fbff2f0
```

検証用 Compose は project `tira-473`、PG57473 / Redis58473 の隔離環境。既存開発 DB と `misskey-infra` は使用しない。

## 差異・残範囲

本家の非待機 cache 書込の失敗は、ここでは診断し、開始済み処理を HTTP 終了時に待つ。成功した参照結果は失敗へ戻さず、DB / Redis の縮退処理は追加しない。共通 UserLite のロール・絵文字・Meta 読取は既存 reader の契約を継承し、本家 cache 全体の鮮度保証は主張しない。

`MiReversiGame` は manifest 追加と機械同期だけで取り込む。既存 migration は変更せず、実 PG で履歴と登録 Entity の schema 一致を確認する。

対局更新は #474 以降、招待・マッチングは #472、ゲーム WS 操作は既存担当へ残る。#192 / #114 全体の完成・完全停止切替は含まない。初回の検証で fixture の native token 長、日時 cursor の乱数境界と組み立てテストの route 一覧を補正した。初回の失敗を最終成功として数えない。

独立レビュー後、プロフィール絵文字の取得を名前・参照先ホストごとの条件へ絞った。修正後は HTTP/PG/Redis **41件**、近傍単体 **51件**、ゲームsource **33件**＋絵文字source **1件** を確認する。最初の成功測定は `ec67b120c5` の commit に保存し、修正後の証跡へ読み替えない。

公開後の独立レビュー追補: cache診断自体がthrowする障害を注入し、HTTP成功後のdrain拒否と未処理Promise拒否を修正前に再現した。cacheの非待機失敗境界で診断のthrowも吸収し、応答と終了待機を維持する。追加後のHTTP/PG/Redisは **42件**、近傍単体51件、ゲームsource33件＋絵文字source1件を再検証した。絵文字sourceには、存在する行の両URLが空文字ならキーと空文字を保持し、存在しない名前は省略する境界も含む。直前の41件の成功は `5c90081fa4` に保存した別測定として保持する。

### #529 の参加者オンライン状態

`readNoteAuthors` の変更後に、固定時刻で実 HTTP の対局一覧・詳細・Redis キャッシュからの詳細を再測定した。10分と3日の各境界、その1ミリ秒前、非表示設定、最終活動日時なしの6条件を固定本家の `UserEntityService.getOnlineStatus` と照合した。キャッシュ取得の前に DB の参加者状態を変更し、スナップショットが使われることも確認した。実行コマンドと現行ファイルの SHA-256 は [current-evidence.json](current-evidence.json) に記録している。
