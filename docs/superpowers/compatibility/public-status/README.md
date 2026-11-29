# 公開稼働情報 #529（限定実装・未完了）

固定本家 `8e07cf085adf7009583d234a208e30436f020e26`。通常 HTTP の `POST /api/ping`、`GET/POST /api/server-info`、`GET/POST /api/get-online-users-count` を移植する。管理者用 server-info は対象外。親 #193 / #114 と #529 全体は未完了。

`source-probe.mjs` は固定コミットの5ファイルと同一の snapshot を確認し、literal endpoint callback・metadata・`UserEntityService.getOnlineStatus` を抽出実行する。時刻・OS・systeminformation は明示入力であり、本家 full HTTP process の測定ではない。実 DB 比較では本家 callback に新実装と同じ TypeORM User repository を渡す。新実装は通常 composition と listening HTTP・PostgreSQL・Redisで検証する。

| 契約 | 比較・検証 |
| --- | --- |
| ping | 時刻ミリ秒の pong。GET 405。health check・稼働時間ではない |
| オンライン人数 | `lastActiveDate > now - 600000`。境界ちょうど・古い日時・nullを除外。未来・remote・停止中・状態非公開も数える。PGと本家callbackで5人を照合 |
| 状態表示 | 10分未満 online、3日未満 active、それ以降 offline。非公開/nullはunknown。7境界を本家methodと比較し、通常note-author readerにも接続 |
| 公開 machine 情報 | 設定無効なら `?`/0、OSへアクセスしない。有効なら hostname、先頭CPU model/CPU数、メモリtotal、先頭filesystem size/usedのみ。明示入力と通常HTTPの実OSで確認 |
| GET/cache | 人数/server-info のguest GETのみ public max-age=60。POST・token付きGET・失敗・ping GET拒否は共通routerのprivate max-age=0。サーバー内部のレスポンスmemoizationは無い |
| 失敗 | 人数DB失敗は500、private cache、復旧後に再取得。設定reader・mem/fs取得失敗と空CPU/fs配列は失敗を伝播し、0へ置き換えない。システム失敗のHTTP変換は注入したportで検証 |
| Meta | 通常の共有Meta cacheを使用。保存だけではwarm cacheを変更せず、refresh後に設定を反映。本家の注入設定を共有cacheへ接続する既存契約を継承し、変更通知全体の新規比較は主張しない |

## 定数監査行の利用側への対応

`responsibility:boot-logging-config-telemetry:34` は以下の利用側を含むため **partial** を維持する。配列値を読み取るだけで配信動作の検証済みにはしない。

| 定数 | 利用側と証跡・残責任 |
| --- | --- |
| USER_ONLINE_THRESHOLD / USER_ACTIVE_THRESHOLD | 新実装 `modules/public-status/public.ts`。count reader と既存 note-author readerで同じ閾値を消費。今回のunit/実DB/HTTP比較 |
| MAX_NOTE_TEXT_LENGTH=3000 | 既存 `modules/note/create-input.ts` の本文/poll上限。[投稿契約](../../../backend-next/posting-contract.md)、[N0/N2比較資料](../note/README.md)と既存 `test/integration/note-create.test.ts` の証跡を継承。投稿再測定は今回していない。drafts等の未移植consumerを完成扱いにしない |
| DB_MAX_NOTE_TEXT_LENGTH=8192 / DB_MAX_IMAGE_COMMENT_LENGTH=512 | 固定本家constと同期Entityの保存上限。今回schemaを変更していない。Drive保存/入力制限等のconsumer全体比較は今回の対象外 |
| FILE_TYPE_IMAGE / FILE_TYPE_BROWSERSAFE | 固定本家constをsnapshot/hashで保持。[画像解析証跡の責任表](../image-ingest/README.md#mime辞書の参照単位)に従う。#280は画像bytes解析/変換の比較であり、ブラウザ安全Content-Type配信の証拠ではない。#284/#321の保存/配信consumerとSVG除外・octet-stream配信は未実装/未検証で、#529を閉じない |

反応ペアcache上限等の、この監査行の名前に含まれない別領域の定数を移植したとは主張しない。

## 検証

専用Compose `tira-round529`、PostgreSQL55529 / Redis56529、ランダムDBとRedisprefixを使用。systeminformationは本家manifestと同じ5.33.15。新たなmigration・API型生成の対象変更は無い。

```sh
node docs/superpowers/compatibility/public-status/source-probe.mjs --check
pnpm --filter backend-next test test/unit/composition/http-app.test.ts test/unit/public-status/public.test.ts
BACKEND_NEXT_TEST_DB_PORT=55529 BACKEND_NEXT_TEST_REDIS_PORT=56529 pnpm --filter backend-next test:integration test/integration/public-status.test.ts
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
node --test scripts/public-status-contract.test.mjs
node scripts/backend-contract-inventory.mjs --check
node scripts/check-shipping.mjs --base 16705d044a
```

近傍unit47件、実依存7件、build/typecheck/shippingはPASS。過去のshared inputを使うroot契約は `compatibility-predecessor.json` と既存 `parallel-inputs` registryで有限差分を逆適用し、実測値/receiptを更新しない。任意の追加driftは復元できないことをnegative testで確認する。測定入力・実ログhashは `current-evidence.json` に記録する。過去のノート長・画像比較を今回の実測とは数えない。

CHANGELOG候補: 新バックエンドの公開稼働情報APIを追加。
