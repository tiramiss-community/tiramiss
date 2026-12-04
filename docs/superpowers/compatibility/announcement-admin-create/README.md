# お知らせ管理作成と #451 の完了範囲

固定本家 `8e07cf085adf7009583d234a208e30436f020e26`、着手元 develop `c8fa953c1e`。通常HTTPの `POST /api/admin/announcements/create`、global/個人宛の `announcementCreated`、`createGlobalAnnouncement` / `createUserAnnouncement` を実装した。既存の[一覧](../announcement-admin-list/README.md)・[更新](../announcement-admin-update/README.md)・[削除](../announcement-admin-delete/README.md)・[期限アーカイブ](../announcement-archive/README.md)と合わせ、#451 の全対象を検証する。マージ前のIssue手動closeは行わず、PRのClosesで追跡する。親 #194/#114、#199 の CheckModeratorsActivity caller 全体を完了とはしない。

入力は認証→現在のroot/admin/moderatorとscope→schema→日時検証の順で確認する。作成は期限が現在時刻以下またはDate範囲外なら固有エラーになる。画像の空文字はnull、他フィールドは本家既定値を保存する。ID生成後に時刻を再評価してisActiveを決定し、insert後にDBの全snapshotを再取得する。新たなtransaction、自動再試行、スキーマは加えない。

保存行がactiveで期限ありなら予約を待ち、その後active行のみ配信する。globalはbroadcast、個人宛は本人のmainStreamに送る。silenceとforExistingUsersによる配信抑止は本家にもなく、個人宛の作成レスポンス/イベントもforYou:false、isReadなしである。個人宛では配信を開始した後にrecipientのusername/hostを取得して監査を開始する。全保存snapshot、actor、個人宛username/hostを監査へ記録する。

保存または再取得の失敗は後続を開始しない。予約失敗時も保存行を残してHTTP500とし、配信/監査を開始しない。配信と監査は非待機でHTTP200を維持し、失敗を診断する。通常アプリのdrainは受理済みの双方を待つ。本家の未処理Promise rejectionは再現しない。inactive行には予約/イベントを作らず監査は記録する。

## #451 の完了条件との対応

| 条件 | 根拠 |
| --- | --- |
| global/個人宛、active/silence等の保存と配信先 | 新createのsource比較、inactive境界のunit、実WebSocketでglobalがguest/本人/他人へ届き個人宛が本人だけへ届くことを検証。silence:trueも配信する。 |
| 期限変更・無効化・削除時の古い予約取消と必要な再設定 | 既存update/deleteの不変receipt、通常HTTP/PG/Redisの現行回帰。期限identity、無変更・消去・過去時刻・再有効化、取消失敗/新規予約失敗と保存済み状態を扱う。 |
| 不正日時・不存在・無権限・queue失敗時の保存/ログ | create固有の日時エラー、FK不存在、DB制約、scope/認可、実Redis ACLによる予約拒否、監査拒否/待機。update/deleteの不存在・エラーUUID・部分副作用は既存receiptと現行回帰を保持。 |

## 比較方法と限界

manifestに固定Git blob/SHA256を保持し、helperはliteral endpoint callback/meta/paramDef、AnnouncementService.create、AnnouncementEntityService.pack、miRepository.insertOne、QueueServiceの予約/IDとGlobalEventServiceの配信メソッドをASTから抽出する。実PostgreSQL RepositoryとRedis/BullMQへ接続し、同じ初期状態のsourceと通常listening HTTPでレスポンス・全保存行・監査actor/type/info・予約ID/data/options・Redis配信を比較する。新規40 integrationはglobal/local個人/remote個人、画像/表示/既定値、schema/日時/権限、失敗とdrain、実WebSocket配送を扱う。新unit4は検証後の期限通過、保存snapshot優先、recipient取得失敗の先行副作用、余分な入力を扱う。

Dateのみ固定し、実I/Oのtimerは固定しない。IDと日時の正規化、AJV/ApiError、監査transportは明示したtest境界であり、本家Nest/Fastifyの全起動・本家認証serializerは今回実測していない。WS側は通常構成の認証・subscriber・channelを使い、個人宛送信後のbroadcast barrierで他人/guestへの漏配信がないことを確認する。非受信を固定sleepで推測しない。

queue接続にsuite専用の一時ACLユーザーを割り当てZADDを拒否する。Luaで失敗前に残る専用prefix内の未索引job hashも観測間で除去する。pubsubには別の一時ユーザーを割り当てPUBLISH拒否を検証する。default ACL、他suiteのprefixやユーザー環境は変更しない。DB制約で監査拒否、実table lockで監査INSERTだけを待機させ、HTTP成功後もdrainが待つことを確認する。

## 再実行と結果

Node26.4.0 / pnpm12.9.1、専用Compose `backend-next-create451`（PostgreSQL18:55451、Redis8:56451）。DBとRedis prefixはsuiteごとに独立。共有node_modulesのsymlinkは使わず、worktreeへlocked installした。

```sh
pnpm install --frozen-lockfile --filter backend-next...
pnpm --filter backend-upstream --filter misskey-reversi build
pnpm --filter backend-next build
pnpm --filter backend-next typecheck
pnpm --filter backend-next test
BACKEND_NEXT_TEST_DB_PORT=55451 BACKEND_NEXT_TEST_REDIS_PORT=56451 pnpm --filter backend-next test:integration test/integration/announcement-admin-create.test.ts test/integration/announcement-admin-update.test.ts test/integration/announcement-admin-delete.test.ts test/integration/announcement-admin-list.test.ts test/integration/announcements.test.ts test/integration/announcement-archive.test.ts
node scripts/backend-contract-inventory.mjs --check
node --test scripts/*-contract*.test.mjs
node scripts/check-shipping.mjs --base c8fa953c1e
```

PASS: 全unit7,374件（既存skip1）、近傍unit79件、告知関連integration158件（新create40を含む）、build/typecheck、変更ファイルlint/SPDX/locale。

helperのインデントのみruntimeRevisionの後に補正し、現在のhelperでcreate40を再実行した。全unitとintegration158は補正前の同じ実装・テスト契約を測定している。

測定結果と実入力hashはcurrent-evidence.jsonおよび保存ログへ結ぶ。既存receiptはpredecessorの有限byte差分で復元し、今回の測定headへ付け替えない。初回全unitのルート一覧期待値1件の失敗は作成ルートを追加して修正し、近傍79件および全unitを再実行した。pgの既存並行query非推奨警告と既存optional replay skipをログに保持する。process suiteと本家full serverの新規測定は対象外。

CHANGELOG候補: backend-nextでお知らせ作成、global/個人宛通知と作成監査に対応。
