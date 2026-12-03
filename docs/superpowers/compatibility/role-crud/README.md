# Role create/delete/admin list #414

親 #181、全体 #114。固定本家 `misskey-dev/misskey@8e07cf085adf7009583d234a208e30436f020e26`、実装基準 `bf8bf47206714f5c0ee5aed47d13a63eff039868`（検証 checkout の `git rev-parse bf8bf47206` を正とする）。

`admin/roles/create` / `delete` は administrator と `write:admin:roles`、`admin/roles/list` は moderator と `read:admin:roles` を要求する。既存の API gate と Role の現在の DB 認可材料を使い、凍結・資格・scope・入力・未知 Role の順序を維持する。list は非公開・探索不可も含め、`lastUsedAt DESC` で返し、期限なし・基準時刻より後の手動割当だけを数える。同時刻の順序保証を追加しない。

create は本家と同じ必須項目、`isExplorable: false` の既定値、任意の `preserveAssignmentOnMoveAccount`（省略時は既存 DB の false）を受け入れる。条件式と policy の内部 JSON を追加検証・正規化しない。小数の displayOrder や長すぎる name はスキーマが通っても本家の整数列・varchar 制約で失敗する。保存 snapshot は policy 補完や usersCount を含めず、日時を ISO にする。

作成・削除は専用 transaction scope で現在の認可材料を読み、保存と `createRole` / `deleteRole` の監査を同時に commit する。削除は対象 Role 行をロックし、手動割当は既存 FK の cascade で削除される。正常 commit 後に操作メモ・自プロセスの材料を無効化し、既存 private role-material 通知と本家の `roleCreated` / `roleDeleted` internal event を試みる。通知本文は保存行の snapshot であり正本として再投入しない。通知障害は確定済み書込を失敗へ戻さず、結果不明 commit を再実行しない。

これは既存 [Role 互換性契約 §7](../../specs/2026-10-17-role-compatibility-contract.md#7-意図的な差異の期待値)と #414 の承認済み境界を作成・削除へ接続する。本家は transaction なしの保存後に event と非待機の監査を開始するので、監査失敗の atomic rollback と完了時点の監査確定は意図的差異である。新しい永続状態・ジョブ・追加復旧保証は足さない。

## 比較と検証

[fixture manifest](../../../../packages/backend-next/test/fixtures/role-crud/manifest.json) は固定 commit、元 RoleService 全体の SHA256、3 endpoint 全文と create/delete literal method の SHA256 を持つ。`crud-source.test.ts` は実際の endpoint schema を Ajv で評価し、新実装の入力成否・最初のエラーを比較する。RoleService の create/delete を TypeScript からそのまま実行し、保存値・監査・event snapshot を比較する。Date と ID、repository の挿入/削除、event、監査は明示 double である。DB 既定値の double はテスト内に限定する。HTTP の表示は既存 `roleResponse` を共有し、既存 #295 の公開 Role 比較も回帰実行する。

`role-crud.test.ts` は分離した PG/Redis、全 migration、実 token と listening HTTP を使う。root/admin/moderator/一般/凍結/失効/guest/無効/native/scoped token、入力拒否順、保存・監査の全 snapshot、private Role の管理一覧と期限付き割当件数、FK cascade、温まった自/他プロセスの policy 材料への反映、Redis で受信した両 internal event を確認する。監査 CHECK 制約障害・保存制約違反で rollback と通知なしを確認する。通知失敗は実 Redis 切断ではなく publish 窓口の明示障害注入で、成功した保存と監査を確認する。結果不明 commit は単体の transaction 窓口の明示障害注入であり、実 PG 通信断の再現ではない。

Node 26.4.0 / pnpm 12.9.1、専用 Compose `backend-next-414`（PG57414 / Redis58414）。独立 node_modules を offline install し、同じ固定バージョンと Node26 でビルド済みの re2 native 成果物を既存検証 checkout からコピーした。旧 backend の build・runtime には依存しない。

```sh
pnpm --filter backend-upstream build
pnpm --filter backend-next build
pnpm --filter backend-next typecheck
pnpm --filter backend-next test test/unit/role test/unit/composition/http-app.test.ts
BACKEND_NEXT_TEST_DB_PORT=57414 BACKEND_NEXT_TEST_REDIS_PORT=58414 pnpm --filter backend-next test:integration test/integration/role-crud.test.ts test/integration/role-public.test.ts test/integration/role-application.test.ts
BACKEND_NEXT_TEST_DB_PORT=57414 BACKEND_NEXT_TEST_REDIS_PORT=58414 pnpm --filter backend-next test:acceptance
node scripts/check-shipping.mjs --base bf8bf47206
```

実測: build/typecheck PASS、近傍 unit 202件/16 files PASS、実 PG/Redis/listening HTTP 44件/3 files PASS（新規22件を含む）。pg は同一 client の並行 query に既存 deprecation warning を出すが、失敗・skip はない。sandbox 内 pnpm wrapper の home store lock は EROFS のため、検証は同じローカル shim を直接実行し、shipping の pnpm は昇格実行する。初回 red は未実装 endpoint の404、初期 fixture の小数 displayOrder が実 DB の整数制約で500となることも確認し、正常系 fixture を整数にした。

既存 Role acceptance 65件/2 files PASS。独立レビューで管理一覧のロールごとの count query を集約クエリへ変更し、公開/管理両方の件数と bind 数の回帰を確認した。初回実装 `8bab703330` の全 unit は6423件成功・既存skip1件/214 files。レビュー修正後は近傍202件と実依存44件、build/typecheckを再実行した。

共有 route assertion と Role helper、対応表の変更は [predecessor.json](predecessor.json) と `scripts/compatibility-inputs/role-crud-414.json` に全 byte の限定差分として登録する。旧 receipt を再測定扱いにせず、既存 projector が固定された前段へ戻せることと未知 drift を拒否することを確認する。広域 root test の初回326件失敗は登録前の共有入力差分。登録後の広域任意 run は時間を要したため途中停止し、影響する current/history checker（Role CRUD・public Role・registry・Meta cache・package import・inventory）90件を選んで再検証し、すべて PASS。inventory --check と最終 shipping（変更lint・SPDX・locale）も PASS。

並行する #654 favorites 一覧との共有ルートは [with-favorites-654.json](with-favorites-654.json) で favorite-only 入力へ戻せる。記録の `d2a4cf4be4` は合成時の出典であり、検証ではその一時 Git object を要求しない。到達可能な `bf8bf47206` と封印済み favorite-only 差分から bytes を復元し、前後の digest と逆適用を照合する。既存 favorite-only→bf8 の限定記録も同梱し、単独と合成の両入力、未知 drift 拒否を32件の関係 checkerで確認した。これは #654 の製品動作の新たな測定ではない。

本家の full Nest/PG/Redis server・本家の認証全体は測定していない。Role 割当/解除 #313、所属一覧 #351、追加更新経路の全反映比較 #416、親 #181/#114 全体は未完了。既存 show/update の業務処理は共有 snapshot helper の公開以外は変更しない。対応表の責務行は作成・削除の有限範囲として記録し、未実装の割当や既存 update の event 契約を完成扱いしない。

## Web レビュー追補（2026-12-03）

管理一覧の認可読取を既存 `readFromPrimary` へ接続した。`role-crud-primary.test.ts` は二つの実 PG データベースで遅延した replica snapshot を明示的に模擬し、有効な moderator の許可と、primary で割当削除後の拒否を確認する。primary pool を1接続に制限し、拒否後も次の query が使えることを確認する。物理 standby の replay 停止を測定した結果ではない。

既存の専用 `rolePublisher` に `socketTimeout = processes.startupTimeoutMs` を指定した。`maxRetriesPerRequest: 0` は再試行回数だけを制限し、応答のない生存 TCP の待機を制限しないためである。タイムアウト時は socket を閉じ、既存の必須接続喪失 `ROLE_PUBLISHER_ENDED` へ渡す。独自の永続再試行や成功保証を追加せず、結果不明の DB 操作を再実行しない。

この publisher は role material 通知、`publishInternalEvent`、posting stream を共有するため、接続上の全 pending command が同じ既存設定の期限を使う。subscriber と general Redis の設定は変更しない。単なる Promise のタイマー競争で接続と pending command を残さず、既存の接続解放契約を使う。

`role-publish-timeout.test.ts` は実 Redis への TCP proxy を使い、接続確認後の PUBLISH の返信だけを破棄する。listening HTTP の作成・更新・削除が期限後も200/204を返し、確定した Role/監査が一度だけ残ること、自プロセスの無効化が行われること、既存の接続喪失診断と全 proxy socket の解放を確認する。修正前は3操作とも2秒後も pending であった。正常な停止・初期接続の近傍回帰は `resources.test.ts` も実行する。

実測: 新規4件（primary1・timeout3）PASS、既存 resources/Role CRUD と合わせ43件/4 files PASS、build/typecheck と変更 lint、unit209件/17 files、既存Role acceptance65件、子プロセス接続寿命13件も PASS。合意した shared inventory baseline `10d9d17619` は通常 merge し、entity:role と entity:reversi_game はその既存 #295/#471 の共通行を維持する。#414 の3 API と CRUD event/audit の責務行だけを今回の根拠へ結ぶ。

Web追補のproxyを、接続ごとの有限なRESP PUBLISHヘッダー断片の蓄積へ修正した。すべての受信分割位置とPUBLISHを引数とする別コマンドを検査し、実HTTPの分割受信ケースも追加した。connectResourcesの起動失敗を含むtry/finallyでproxyを必ず解放する。proxy近傍6件・型検査・変更lintがPASS。製品コードと既存runtime測定は変更していない。
