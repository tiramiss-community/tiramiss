# お知らせ管理削除 (#451 の限定範囲)

固定本家 `8e07cf085adf7009583d234a208e30436f020e26`、着手元 develop `f479b45158`。通常の HTTP composition に `POST /api/admin/announcements/delete` を追加する。PR #690 の管理一覧に続く削除のみを扱い、#451 の作成・更新・作成イベント、親 #194/#114 の完了は主張しない。#547 の Role 作成・削除監査は PR #686 で比較済みであり、割当・解除の実装 #313 をこの作業へ含めない。

本家の順序は対象取得 → DB削除（既読行をCASCADE削除）→ 保存済み autoArchiveAt に対応する予約だけを取消 → 個人宛なら利用者情報取得 → 非待機の監査書き込み。対象が非activeでも期限があれば取消を試みる。日時の異なる旧ジョブには触れない。global は deleteGlobalAnnouncement、個人宛は deleteUserAnnouncement とし、actor・保存前のお知らせ全snapshot・対象利用者のusername/hostを保存する。

保存失敗は予約・監査を変更しない。Redis取消失敗は削除済みの状態を残してHTTP500となり、監査は開始しない。本家同様、存在しないジョブの取消は成功し、対象不存在は固有の NO_SUCH_ANNOUNCEMENT（ecad8040-a276-4e85-bda9-015a708d291e）。再実行は同じ不存在応答となり、監査を重複記録しない。監査書込の拒否は削除成功を維持し、診断してHTTP終了時のdrainで受理済み書き込みを待つ。本家の未処理Promise rejectionは再現しない。

## 比較と限界

`test/fixtures/announcement-admin-delete/manifest.json` に固定Git blobとSHA256を記録した。helper はfixtureのSHA256を検査し、literal endpoint callback/meta/paramDef、AnnouncementService.delete、QueueService.clearAnnouncementArchive/announcementArchiveJobId をASTで抽出実行する。同じ実PostgreSQLのTypeORM repositoryとRedisのBullMQ queueを使い、source実行後の保存行・既読行・監査のactor/type/info・予約一覧を保存し、fixtureを戻して通常listening HTTPの結果と比較する。本家のaudit transport/ID生成、AJV/ApiErrorは明示doubleであり、本家Nest/Fastify全体の起動や本家認証serializerの新規測定ではない。

global/個人宛、local/remote利用者、active/inactive、期限有無、全保存属性、既読CASCADE、正確な予約ID、role/scope/凍結による認可、入力不正、GET/private cache、不存在/再実行を検証した。DB triggerでDELETEを拒否し、専用RedisのACLでEVAL/EVALSHAを拒否して取消失敗境界をsourceと比較する。実際にジョブをロックした場合の取消戻り値0を本家と比較し、予約はactiveのまま残り、削除・監査は成功することも確認する。実CHECK制約でaudit失敗後の204・削除済み・予約取消済み・診断を確認する。実user行のFKロックで監査INSERTだけを待機させ、HTTP204が先に返り、通常アプリのdrainが解放後の保存まで待つことを確認する。ID乱数suffix・診断UUID・内部DB例外文言の一致、作成/更新や作成通知・配信は主張しない。

## 再実行

2026-12-04、Node26.13.1 / pnpm12.9.1、専用Compose `tira-delete451`（PostgreSQL18:55547、Redis8:56547）、テストごとに独立DB/Redis prefixを使用した。

```sh
pnpm install --offline --frozen-lockfile --filter backend-next...
pnpm --filter backend-upstream --filter misskey-reversi build
pnpm --filter backend-next build
pnpm --filter backend-next typecheck
pnpm --filter backend-next test test/unit/announcement-admin-delete.test.ts test/unit/announcement-admin-list.test.ts test/unit/announcement-archive.test.ts test/unit/announcements.test.ts test/unit/composition/http-app.test.ts
BACKEND_NEXT_TEST_DB_PORT=55547 BACKEND_NEXT_TEST_REDIS_PORT=56547 pnpm --filter backend-next test:integration test/integration/announcement-admin-delete.test.ts test/integration/announcement-admin-list.test.ts test/integration/announcements.test.ts test/integration/announcement-archive.test.ts
node scripts/backend-contract-inventory.mjs --check
node scripts/check-shipping.mjs --base f479b45158
```

PASS: 近傍unit62件、実HTTP/PG/Redis93件（新削除16件）、build/typecheck、lint/SPDX/locale。pgの並行query非推奨警告は既存のmigrate/接続起動にも出るため、失敗や無警告とは扱わずログに残す。初回は未実装のHTTP404を確認し、source helperの同期validation例外をasync境界へ揃えた。端末既定pnpmは読み取り専用engine storeで失敗したため、既存のpnpm12.9.1をPATHへ配置して検証した。

変更した共有入力の旧byte列は有限のpredecessorに記録し、過去receiptの測定headを今回へ付け替えない。

CHANGELOG候補: backend-nextでお知らせ削除、アーカイブ予約取消と削除監査に対応。
