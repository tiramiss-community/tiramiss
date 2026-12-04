# お知らせ管理更新（#451 の限定範囲）

固定本家 `8e07cf085adf7009583d234a208e30436f020e26`、着手元 develop `dcdd88fe2973b714eea308ccb98ce8cf73ca2c3a`。通常HTTPの `POST /api/admin/announcements/update` を実装する。管理一覧・削除に続く更新sliceであり、作成・announcementCreated、#451/#194/#114 全体は未完了。

現在のmoderator/administrator/rootと `write:admin:announcements` を確認し、入力検査→不正日時の検査→対象取得→更新→保存後の再取得→必要な予約操作→監査の順に実行する。期限は負数とDateの範囲外を固有エラーにし、0・過去日時も本家同様に受け付ける。autoArchiveAt省略は保存値を維持し、nullは消去する。imageUrlは省略・null・空文字のいずれもnullを保存する。本家の部分更新、userId固定、既読行維持とupdatedAt更新を維持する。

保存前後の期限またはisActiveが変わったときだけ、保存前の期限に対応する予約を取消し、保存後がactiveかつ期限ありなら新しい予約を作る。変更のない予約・他日時のジョブには触れない。保存失敗は後続を開始しない。再読取・予約取消・再設定の失敗は先行する保存や取消を巻き戻さず、監査前でHTTP500になる。新たなtransactionや自動再試行は追加しない。

globalはupdateGlobalAnnouncement、個人宛はupdateUserAnnouncement。actor、対象ID、保存前後の全snapshotと個人宛のusername/hostを記録する。監査は非待機でHTTP204を維持し、拒否を診断して通常アプリの終了時drainで受理済み書込みを待つ。本家の未処理Promise rejectionは再現しない。

## 比較方法と限界

fixture manifestは固定Git blob・SHA256を保持する。既存削除sliceと同一のAnnouncementService/QueueServiceはそのfixtureを参照し、更新endpointだけを追加した。helperはhashを検査してliteral callback/meta/paramDef、AnnouncementService.update、QueueServiceの取消/予約/ID生成メソッドをASTから抽出し、実PostgreSQLのRepositoryと実RedisのBullMQ queueへ接続する。同じfixture状態へ戻し、通常listening HTTPと保存行・既読行・監査actor/type/info・queueのID/data/optionsを比較する。Dateだけを固定し、HTTPやDB/Redisのtimerは実時間で動かす。audit transport、ID生成、AJV/ApiErrorは明示double。本家Nest/Fastify全体と本家認証serializerを新規測定したものではない。

新規25件はglobal/個人宛・local/remote、active/inactive、期限変更/消去/過去/追加/無変更、画像省略/空文字/非空、入力・日時・不存在・権限/scope、保存拒否・予約失敗・監査拒否・監査待機を扱う。PG triggerでUPDATE拒否、CHECK制約で監査拒否、実table lockで監査INSERTだけを保留する。HTTP204が先に返り、drainが解放前に完了しないことを確認する。

Redisの失敗注入はsuite専用の一時ACLユーザーをqueue接続だけへ設定し、EVAL/EVALSHAまたはZADDを拒否する。defaultユーザーの権限は変更せず、一時ユーザーは接続終了後に削除する。ZADD拒否時はLua内の先行書込みによる未索引job hashもsourceと新実装で比較し、次の観測前に専用queueの当該keyだけを消す。先行取消や保存を完全rollbackしたとは扱わない。既存のlocked job取消戻り値0・workerの期限照合は削除/アーカイブsliceの証跡を維持する。

## 再実行と結果

2026-12-04、Node26.13.1 / pnpm12.9.1、専用Compose `tira-update451`（PostgreSQL18:55551、Redis8:56551）。各suiteは独立DB・Redis prefixを使用する。

```sh
pnpm install --offline --frozen-lockfile --filter backend-next...
pnpm --filter backend-upstream --filter misskey-reversi build
pnpm --filter backend-next build
pnpm --filter backend-next typecheck
pnpm --filter backend-next test test/unit/announcement-admin-update.test.ts test/unit/announcement-admin-delete.test.ts test/unit/announcement-admin-list.test.ts test/unit/announcement-archive.test.ts test/unit/announcements.test.ts test/unit/composition/http-app.test.ts
BACKEND_NEXT_TEST_DB_PORT=55551 BACKEND_NEXT_TEST_REDIS_PORT=56551 pnpm --filter backend-next test:integration test/integration/announcement-admin-update.test.ts test/integration/announcement-admin-delete.test.ts test/integration/announcement-admin-list.test.ts test/integration/announcement-archive.test.ts test/integration/announcements.test.ts
node scripts/backend-contract-inventory.mjs --check
node --test scripts/announcement-admin-update-contract.test.mjs scripts/announcement-admin-delete-contract.test.mjs scripts/announcement-delete-drain-contract.test.mjs scripts/announcement-admin-list-contract.test.mjs
node scripts/check-shipping.mjs --base dcdd88fe29
```

PASS: 近傍unit75件、実HTTP/PG/Redis118件（新更新25件）、build/typecheck、変更ファイルlint/SPDX/locale。pgの既存並行query非推奨警告はログに保持する。初回の未実装module失敗、Enum型の調整、ACL注入の試行は履歴ログへ保存し、PASS測定とは区別する。端末の既定pnpmは読み取り専用store lockで失敗し、既存pnpm12.9.1による専用worktreeへのinstallで検証した。

current-evidence.jsonは実装入力・fixture・測定ログを記録する。変更した共有入力の旧byte列は有限predecessorへ保存し、以前のreceiptを今回の測定headへ付け替えない。変更後の単体/結合検証は保存した実入力へhashで結ぶ。広域全test/process、本家full server、作成/作成通知の完成は主張しない。

CHANGELOG候補: backend-nextでお知らせ更新、期限予約の取消・再設定と更新監査に対応。
