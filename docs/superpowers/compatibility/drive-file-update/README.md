# Drive属性更新・一括移動 (#464)

固定本家 `8e07cf085adf7009583d234a208e30436f020e26` と比較する。先行 #279 は CLOSED で、既存の self pack と純粋変換を再利用する。親 #188/#114、バイト置換、Drive channelの購読配信 #465、upload/delete は本変更で完了しない。

## 契約と実装

通常 `POST /api/drive/files/update` は `write:drive` を要求する。本人または有効なmoderatorが名前・comment・sensitive・folderを変更できる。所有者のあるファイルのfolderは**ファイルの所有者**のものに限る。所有者nullのファイルでは、本家 `postgres.ts` の `null:ignore` に合わせ所有者条件を外し、既存folderを受け付ける。未知folderは `NO_SUCH_FOLDER` のまま。省略値を保持し、nullのcomment/folderを保存する。名前の検査、ファイル読取後の現在時刻で評価する所有者の `alwaysMarkNsfw`、folderの検査順と本家のエラーIDを維持する。既にfalseのsensitiveをfalseにする操作は `alwaysMarkNsfw` でも許可する。

保存後にファイルを再読込して `self:true`、detail/withUserなしでpackする。保存失敗はpackを開始せず、pack失敗は保存を残してイベント/監査を開始しない。所有者があれば `fileUpdated` を非待機で開始し、その後に現在時刻でmoderator資格を再評価し、他人のsensitive変更だけ監査する。pack待機中のロール期限切れは保存とイベントを残して監査を省略する。監査IDは監査開始時刻から生成する。監査所有者の読取失敗はHTTP500となるが、既に保存・開始したイベントは残る。unownedはstreamなし・owner欄nullの監査。監査種別は既存の共通appenderを使う。出版/監査の非同期失敗は診断し、保存済みのHTTP成功を取り消さない。通常HTTP appのdrainに接続し、開始済み処理を終了時に待つ。packも呼出時刻を明示するが、更新のself packはwithUser/detailなしのためRole期限評価を行わない。

`POST /api/drive/files/move-bulk` は一意の1–100個ID、folder省略/nullでルートへ移動する。本人所有行だけを一括更新する。不存在/他人のファイルは無視し、moderatorも他人の行を移動しない。他人/不存在folderは本家どおり実 `findOneByOrFail` の内部エラー（診断 `EntityNotFoundError`）扱い。pack・イベント・監査はない。bulkはactorの無関係なRole policy/privilegeを評価せず、更新のmoderator判定もpolicyを計算しない。所有者policyは本家の `getUserPolicies` に相当する既存評価を維持する。

業務処理は `modules/drive/file-update.ts`、永続化とpack材料は `platform/database/drive-file-update.ts`、HTTPと非待機副作用の組み立ては `composition/drive-file-update-http.ts` が所有する。

## 有限比較と実測

`source-probe.mjs` はGitオブジェクトから固定本家の `DriveService.updateFile/moveFiles`、実endpoint callback/schema、名前検査を抽出して実行する。固定 `postgres.ts` のnull/undefined設定も抽出し、同じTypeORMのquery builderで所有者nullがWHERE条件から除かれることを実測する。入力は `corpus.json`、出力は `observations.json`。manifestに抽出元SHA256、corpus hashを保持する。

Repository・Role・pack・監査・publisherは明示doubleであり、本家full HTTP/PGを起動した比較ではない。pack doubleは保存済み行を返し、実pack自体は先行 #279 の比較を再利用する。source側と新UseCaseの38ケースでエラーID・保存行・pack結果・イベント・監査・開始順を一致確認する。全属性省略の更新はこのin-memory source比較に含めない。実PGテストでは本家と同じTypeORMの空UPDATE失敗を確認する。

2026-11-29、基準 `db4ddace2e58c863648673473688b25cd0458187` からの専用worktreeで実測:

- 固定source再生成/`--check`: **38ケース PASS**、新UseCaseの同一38ケース **PASS**。
- 近傍単体 `test/unit/drive` + `test/unit/note/files.test.ts`: **405ケース PASS**。HTTP compositionの経路/credential gate単体 **19件 PASS**。
- 実HTTP/PG/分離pubsub Redis: 新規 **26件** + 既存照会 **12件**、合計 **38件 PASS**。
- build/typecheck、upstream `sync:check`、変更ファイルlint/SPDX/locale: PASS。

実依存テストは通常のtoken HTTP、DB保存、owner/他人/moderator/admin/root/unowned、条件付き/期限切れRole、入力制約、実PG CHECKによる更新失敗、pack/owner読取障害、実Redisイベント、監査保存と副作用失敗、遅延イベントのHTTP非待機とdrainを確認する。別pubsubへ実イベントを送り、通常Redisが無通知であることも確認する。full unit/process全体は再実行していない。

初回の35-case/402-unit/31-HTTP記録と訂正範囲は [previous-evidence.json](previous-evidence.json) に固定Git treeとhashで保持する。初回の厳密null一致double・所有者nullへのfolder制限・受付時監査日時・広すぎるactor policy評価の主張を現行証拠へ持ち越さない。新しい所有者null3件、遅延監査1件、期限失効1件、無関係policy1件、ファイル読取中のowner policy期限失効1件を追加した。HTTP composition共通ファイルの独立変更は [route-component.json](route-component.json) と `scripts/compatibility-inputs/drive-file-update.json` で既存hash契約へ接続する。pgの並行query deprecation警告は既存migration準備で発生し、テスト失敗はない。

Node26.13.1/pnpm12.9.1、専用Compose `backend-next-464`、PG55464/Redis56464/pubsub56465。offline install後のre2欠落/ABI不一致をworktree内のnative再buildで解消した（リポジトリ変更なし）。

## 再現

```sh
node docs/superpowers/compatibility/drive-file-update/source-probe.mjs --check
pnpm --filter backend-next test test/unit/drive test/unit/note/files.test.ts
BACKEND_NEXT_TEST_DB_PORT=55464 BACKEND_NEXT_TEST_REDIS_PORT=56464 BACKEND_NEXT_TEST_PUBSUB_REDIS_PORT=56465 pnpm --filter backend-next test:integration test/integration/drive-file-update.test.ts test/integration/drive-files.test.ts
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
node scripts/check-shipping.mjs --base db4ddace2e58c863648673473688b25cd0458187
```

Role/Metaは既存DB readerを使用する。本家cacheの鮮度・失敗境界と全RoleServiceの同等性はこの有限比較では主張せず、#217と既存の差異を維持する。schema/Entity/migrationの追加はない。旧backend/misskey-jsの型生成は対象外。
