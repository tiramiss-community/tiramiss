# 本家実装の気になる点・直したほうが良い点

新実装の調査・移植の途中で見つけた、本家（misskey-dev/misskey）の実装上の問題・リスクを残す。新実装でその挙動を引き継いだか、変えたかも記録する。本家へ報告・修正提案するときの材料にもする。

基準の本家は `8e07cf085adf7009583d234a208e30436f020e26`（[`packages/backend-upstream/upstream-sync.json`](../../../packages/backend-upstream/upstream-sync.json) と同じ）。

## 書かないもの

- **脆弱性・セキュリティに関わるもの。** このリポジトリは公開されており、ここに書くことは公表と同じになる。これらは下の「セキュリティに関わるもの」に従い、`security/` に置く。
- fork固有機能の問題、好みの違い、本家の挙動の単なる説明。
- 新実装との差異そのもの。それは各比較資料（`docs/superpowers/compatibility/`）の意図的差異に書き、ここからはリンクする。

## 置き方

- 本家のソースと同じパスにディレクトリを切り、ソースと同じ名前に `.md` を付けたファイルに書く。例：`packages/backend/src/core/PageService.ts` → [`packages/backend/src/core/PageService.md`](packages/backend/src/core/PageService.md)。
- 1項目ごとに、通し番号のID（`UF-001`…）を見出しにする。IDは使い回さない。
- 複数のファイルにまたがる問題は、主なファイルの md に書く。下の索引には関係するファイルをすべて挙げる。
- 本家の固定SHAを更新するとき（[#136](https://github.com/tiramiss-community/tiramiss/issues/136)）は、各項目の行番号と「本家への報告」の状態を見直す。本家で直った項目は消さずに状態を更新する。

各項目には次を書く。

```md
### UF-000 一行の要約

- 本家: 固定SHAへのリンクと行番号
- 内容: 何が起きるか
- 影響: 誰に、どう困るか
- 新実装での扱い: 同じ挙動を引き継いだ／変えた（比較資料の差異へのリンク）／未移植（担当Issue）
- 本家への報告: 未報告／報告済み（リンク）／本家で修正済み（コミット）
```

## セキュリティに関わるもの

脆弱性になり得るもの（認証・認可の回避、情報漏洩、接続や資源を占有させられる挙動など）は、`security/` の下に同じ置き方で書く。例：`security/packages/backend/src/server/api/ApiCallService.md`。

- `security/` はルートの `.gitignore` で除外しており、各自の手元にだけ残る。コミット・push・Issue・PR・外部サービスへの送信に、その内容を含めない。
- ここで禁じる送信は、公開・共有のための送信（コミット・push・Issue・PR・チャット・外部サービスへの投稿など）を指す。作業中のAIエージェントがモデルの処理として内容を扱うことは含めない。セキュリティに関わる内容をAIエージェントに扱わせてよいかは、利用者がそのエージェントの契約・データの扱いの設定で判断し、扱わせない環境では人が手元で記録する。
- 唯一の例外は、本家への非公開の報告。本家の[セキュリティ報告フォーム](https://github.com/misskey-dev/misskey/security/policy)から、人が直接行う。AIエージェントは見つけたものを `security/` に書いてユーザーに伝えるだけで、報告そのものは行わない。
- IDは `SEC-001` から通し番号にし、公開側の索引には載せない。本家で修正・公表された後に公開側へ移すかは、人が判断する。

## 索引

| ID | 本家のファイル | 要約 | 新実装 | 本家への報告 |
| --- | --- | --- | --- | --- |
| [UF-049](packages/backend/src/server/api/endpoints/notes/search-by-tag.md) | `server/api/endpoints/notes/search-by-tag.ts` | 複合タグのバインドが最終タグに上書きされる（実 PG で再現） | ユーザー承認により全 AND・OR 条件を評価（#497） | 未報告 |
| [UF-047](packages/backend/src/core/AbuseReportService.md#uf-047-転送の保存後に配送依頼が失敗すると再操作を拒否する) | `core/AbuseReportService.ts` | actor 取得・配送依頼より先に転送済みを保存する | 引き継いだ（投入失敗は診断、#536） | 未報告 |
| [UF-048](packages/backend/src/core/AbuseReportService.md#uf-048-同時に転送すると複数のジョブが生じ得る) | `core/AbuseReportService.ts` | 転送済みの判定と保存が直列化されず、複数の配送ジョブが生じるケースを再現（実 PG / Redis） | 引き継いだ（#536） | 未報告 |
| [UF-044](packages/backend/src/server/api/ApiCallService.md) | `server/api/ApiCallService.ts`・`users/search.ts` | 利用者全文検索の匿名呼び出しが入力検証前に 500 になる | ユーザー承認により共通の資格エラーへ変更（#499） | 未報告 |
| [UF-045](packages/backend/src/core/UserSearchService.md) | `core/UserSearchService.ts`・`core/entities/UserEntityService.ts` | 補完検索の応答順序が候補順位を失う | 引き継いだ（#499） | 未報告 |
| [UF-046](packages/backend/src/core/UserSearchService.md#uf-046-全文検索の名前と自己紹介の結果に重複がある) | `core/UserSearchService.ts` | 全文検索の名前と自己紹介の結果に重複がある | 引き継いだ（#499） | 未報告 |
| [UF-042](packages/backend/src/server/api/endpoints/federation/instances.md) | `server/api/endpoints/federation/instances.ts` | pubSub の順序で followingCount が上書きされる | 引き継いだ（#361） | 未報告 |
| [UF-033](packages/backend/src/server/api/endpoints/antennas/create.md) | `server/api/endpoints/antennas/create.ts` | 同時作成の件数確認と保存が直列化されない（source読解） | 引き継いだ（#314） | 未報告 |
| [UF-034](packages/backend/src/models/_.md) | `models/_.ts`・`antennas/create.ts`・`antennas/update.ts` | 保存直後の再読込がreplica遅延の影響を受ける（source読解） | 引き継いだ（#314） | 未報告 |
| [UF-001](packages/backend/src/core/ModerationLogService.md#uf-001-モデレーションログの書き込み失敗が検出されない) | `core/ModerationLogService.ts` ほか全57の呼び出し元 | モデレーションログの書き込み失敗が検出されない | 変えた | 未報告 |
| [UF-002](packages/backend/src/core/PageService.md#uf-002-ページ削除がロールバックしても削除ログが残る) | `core/PageService.ts` | ページ削除がロールバックしても削除ログが残る | 同じトランザクションで監査を確定（#340） | 未報告 |
| [UF-043](packages/backend/src/core/PageService.md#uf-043-作成と更新が競合するとノート参照件数がずれる) | `core/PageService.ts`・`models/_.ts` | 作成後の再取得前に更新が確定すると旧参照を減算し、新参照を二重加算する | 固定本家と新実装で実 PG 比較（#340） | 未報告 |
| [UF-003](packages/backend/src/core/DeleteAccountService.md#uf-003-アカウント削除の前に削除ログを書く) | `core/DeleteAccountService.ts` | アカウント削除の前に削除ログを書く | 未移植（#199） | 未報告 |
| [UF-004](packages/backend/src/server/api/endpoints/admin/queue/clear.md#uf-004-queueの消去を待たずに成功を返しログを書く) | `server/api/endpoints/admin/queue/clear.ts` | queueの消去を待たずに成功を返し、ログを書く | 引き継いだ（失敗は診断） | 未報告 |
| [UF-005](packages/backend/src/server/api/endpoints/admin/queue/promote-jobs.md#uf-005-遅延ジョブの前倒しを待たずに成功を返しログを書く) | `server/api/endpoints/admin/queue/promote-jobs.ts` | 遅延ジョブの前倒しを待たずに成功を返し、ログを書く | 引き継いだ（失敗は診断） | 未報告 |
| [UF-006](packages/backend/src/server/api/endpoints/admin/queue/retry-job.md#uf-006-ジョブの再試行を待たずに成功を返す) | `server/api/endpoints/admin/queue/retry-job.ts` | ジョブの再試行を待たずに成功を返す | 引き継いだ（失敗は診断） | 未報告 |
| [UF-007](packages/backend/src/server/api/endpoints/admin/queue/remove-job.md#uf-007-ジョブの削除を待たずに成功を返す) | `server/api/endpoints/admin/queue/remove-job.ts` | ジョブの削除を待たずに成功を返す | 引き継いだ（失敗は診断） | 未報告 |
| [UF-009](packages/backend/src/server/web/UrlPreviewService.md#uf-009-summalyの共有optionsが並行取得の言語を上書きする) | `server/web/UrlPreviewService.ts`、`package.json`、Summaly `src/index.ts`（配布物 `built/index.js`） | Summaly 5.5.2の共有optionsで並行previewの言語が変わる | 引き継いだ（#377/#560） | 未報告 |
| [UF-010](packages/backend/src/server/api/endpoints/drive/folders/create.md#uf-010-フォルダー名の入力上限と保存先の長さが異なる) | `server/api/endpoints/drive/folders/create.ts`・`update.ts`・`models/DriveFolder.ts` | 入力は200文字、保存先は128文字で保存時に失敗する | 引き継いだ（#278） | 未報告 |
| [UF-011](packages/backend/src/server/api/endpoints/drive/folders/update.md#uf-011-フォルダーの同時更新で別の列の変更を古い値に戻す) | `server/api/endpoints/drive/folders/update.ts` | 名前・親の同時更新で先の別列変更を古い値に戻す | 引き継いだ（#278） | 未報告 |
| [UF-012](packages/backend/src/core/MetaService.md#uf-012-取得中の古いmetaが通知済みの値を上書きする) | `core/MetaService.ts` | 取得中の古いMetaが通知後にcacheを上書きする | 引き継いだ（#317） | 未報告 |
| [UF-013](packages/backend/src/core/MetaService.md#uf-013-周期再取得のdbエラーにrejection-handlerがない) | `core/MetaService.ts` | 周期再取得のDB失敗が未処理rejectionになる | loggerへ報告（#317） | 未報告 |
| [UF-014](packages/backend/src/server/web/ClientServerService.md#uf-014-twemojiバッジの96px指定に対して512pxが出力される) | `server/web/ClientServerService.ts` | Sharp 0.35.5の固定画像バッジが96px指定に対して512pxになる | 引き継いだ（#555） | 未報告 |
| [UF-015](packages/backend/src/core/entities/PageEntityService.md#uf-015-旧content書戻しのdb失敗が未処理rejectionになる) | `core/entities/PageEntityService.ts` | 旧inputの非待機書戻しにrejection handlerがない | 完了を待ち、失敗はloggerへ報告（#293、#850） | 未報告 |
| [UF-024](packages/backend/src/server/api/endpoints/pages/like.md) | `server/api/endpoints/pages/like.ts`・`unlike.ts` | Like行と独立した非待機件数更新の失敗で件数がずれる | 引き継いだ（失敗は診断、#421） | 未報告 |
| [UF-026](packages/backend/src/server/api/endpoints/flash/delete.md) | `server/api/endpoints/flash/delete.ts` | 削除後の作者取得失敗で削除済みのままエラーになる | 引き継いだ（#423） | 未報告 |
| [UF-016](packages/backend/src/core/QueueService.md#uf-016-アーカイブ予約の存在確認後に削除されると再投入しない) | `core/QueueService.ts` | 存在確認後に削除されたアーカイブ予約を再投入しない | 引き継いだ（#449/#450） | 未報告 |
| [UF-017](packages/backend/src/core/chart/core.md#uf-017-空の過去区間では現在の最新行により既存totalの補間を失う) | `core/chart/core.ts` | 空の過去区間が最新行を使い既存totalの補間を失う | 引き継いだ（#319） | 未報告 |
| [UF-018](packages/backend/src/core/chart/core.md#uf-018-resyncは未flushのtotal差分をそのまま再適用する) | `core/chart/core.ts`・`charts/users.ts` | resync後に保留total差分が再適用される | 引き継いだ（#319） | 未報告 |
| [UF-019](packages/backend/src/server/NodeinfoServerService.md#uf-019-共有文書キャッシュがnodeinfoの版間で書き換わる) | `server/NodeinfoServerService.ts` | 共有cacheで2.0が2.1のrepositoryを削除し、最初の版がhomepageを決める | 引き継いだ（#531） | 未報告 |
| [UF-020](packages/backend/src/server/api/endpoints/admin/ad/list.md) | `server/api/endpoints/admin/ad/list.ts` | 非掲載広告の未来開始条件がカーソル範囲を越える | 引き継いだ（#540） | 未報告 |
| [UF-021](packages/backend/src/server/api/endpoints/admin/ad/update.md) | `server/api/endpoints/admin/ad/update.ts` | 時刻0が更新されず空更新が内部エラーになる | 引き継いだ（#540） | 未報告 |
| [UF-022](packages/backend/src/daemons/ServerStatsService.md) | `daemons/ServerStatsService.ts` | 計測 Promise の失敗が timer 呼出元で処理されない | 変えた（#467） | 未報告 |
| [UF-023](packages/backend/src/server/api/stream/channels/user-list.md) | `server/api/stream/channels/user-list.ts` | membershipのprojectionにwithRepliesが含まれない | 引き継いだ（#458） | 未報告 |
| [UF-025](packages/backend/src/queue/processors/CleanRemoteNotesProcessorService.md) | `queue/processors/CleanRemoteNotesProcessorService.ts` | 候補判定後の参照追加はCASCADE/SET NULL、最小timeout退避は11 rootを飛ばす | 引き継いだ（#515） | 未報告 |
| [UF-027](packages/backend/src/core/FlashService.md) | `core/FlashService.ts` | Play 複数語検索のパラメーターが最後の語で上書きされる | 引き継いだ（#424） | 未報告 |
| [UF-028](packages/backend/src/server/api/endpoints/flash/unlike.md) | `server/api/endpoints/flash/unlike.ts` | 同じ like の並行 unlike は削除0件でも count を減らす | 引き継いだ（#424） | 未報告 |
| [UF-029](packages/backend/src/core/ReversiService.md) | `core/ReversiService.ts` | 招待/ランダム待機のpipelineがZADD拒否を結果配列から検出しない | 引き継いだ（#471、実Redisで比較） | 未報告 |
| [UF-030](packages/backend/src/core/ChannelMutingService.md) | `core/ChannelMutingService.ts` | cold cacheで保存済channel muteを見落とし重複作成・解除失敗になる | 引き継いだ（#504） | 未報告 |
| [UF-031](packages/backend/src/core/ChannelMutingService.md#uf-031-expired-id-deletion-can-exceed-the-postgresql-bind-parameter-limit) | `core/ChannelMutingService.ts` | 大きな期限切れID集合が単一DELETEのbind上限を超える | 引き継いだ（#504） | 未報告 |
| [UF-032](packages/backend/src/core/ChannelMutingService.md#uf-032-a-refresh-started-before-unmute-can-refill-stale-material-after-invalidation) | `core/ChannelMutingService.ts` / `misc/cache.ts` | 先行refreshがunmute後に古い集合を再登録できる | 引き継いだ（#504） | 未報告 |
| [UF-035](packages/backend/src/core/ChannelMutingService.md#uf-035-replica-lag-can-persist-in-channel-mute-cache) | `core/ChannelMutingService.ts` / `models/RepositoryModule.ts` / `postgres.ts` | replicaの古い集合がchannel mute cacheへ保持され得る（runner選択実測・効果は推論） | 引き継いだ（#504） | 未報告 |
| [UF-036](packages/backend/src/core/UserMutingService.md#uf-036-a-previous-refresh-can-overwrite-the-result-of-unmute) | `core/UserMutingService.ts` / `misc/cache.ts` | 先行refreshがunmute後に古いユーザーミュート集合を再登録できる | 引き継いだ（#417、literal cache比較） | 未報告 |
| [UF-037](packages/backend/src/core/UserMutingService.md#uf-037-replica-lag-can-populate-the-userrenote-mute-cache) | `core/CacheService.ts` / `models/RepositoryModule.ts` / `postgres.ts` | replicaの古い集合がuser/renote mute cacheに残る可能性（runner観測・効果は推論） | 引き継いだ（#417） | 未報告 |
| [UF-038](packages/backend/src/server/api/endpoints/gallery/posts/unlike.md) | `server/api/endpoints/gallery/posts/unlike.ts` | 同じ like の並行 unlike は削除0件でも ranking と count を減らす | 引き継いだ（#426、実PG/HTTP/Redis比較） | 未報告 |
| [UF-039](packages/backend/src/core/NoteDraftService.md) | `core/NoteDraftService.ts`・`notes/drafts/update.ts` | 下書き更新で投票・予約の有無と保存値がずれる | 引き継いだ（#438、実PG/HTTP/Redis比較） | 未報告 |
| [UF-040](packages/backend/src/core/CustomEmojiService.md) | `core/CustomEmojiService.ts`・`core/entities/EmojiEntityService.ts` | 不存在 ID を含む絵文字の一括編集は保存後に内部エラーを返す | 引き継いだ（#538、実PG/HTTP/Redis/WS比較） | 未報告 |
| [UF-041](packages/backend/src/core/NotePiningService.md) | `core/NotePiningService.ts` | 同時追加が pin 上限を超え、解除配送が削除の完了より先に進む | ユーザー承認により変更（#410） | 未報告 |
