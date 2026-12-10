# Role解除と監査の比較（#313 / #547）

本家は `misskey-dev/misskey@8e07cf085adf7009583d234a208e30436f020e26`、着手基準は develop `ed9823a42a29f414bd42ba20a3091f52a0b298a7`。#414 の作成・削除とその監査証拠は既存成果を維持する。今回は `admin/roles/unassign` と `unassignRole` のみを追加する。#313 / #547 / #181 / #194 は割当と `roleAssigned` 通知保存を残すため未完了である。#298 はまだOPENであり、割当の先行依存として残る。

## 比較した契約

| 条件 | 固定本家 | 新実装の確認 |
| --- | --- | --- |
| 正常解除 | RoleAssignmentを削除、lastUsedAt更新、userRoleUnassigned、actor付きunassignRole監査 | 実HTTP204・空本文、実PG行削除・lastUsedAt、actor/type/info全体。温まった自接続・別接続の権限/policyを実Redis通知で更新 |
| root/admin/moderator、凍結、資格期限、scope、guest/無効token | requireModerator / write:admin:roles。canEditMembersByModeratorがfalseならadministratorのみ | 実token HTTPで拒否順・固定error ID・監査なしを確認。対象ユーザーが持つ管理者Roleを除いた一般callerも403 |
| Role/User不存在 | role→編集可否→userの順、各固定error ID | HTTP400、対象行を維持し監査なし |
| 未割当 | RoleService.NotAssignedErrorは通常Errorで、endpointは変換しない | HTTP500 INTERNAL_ERROR。宣言されたNOT_ASSIGNED（400）へ読み替えない。literal ApiCallService catchも実行 |
| 期限切れ | expiresAt < nowなら削除後に同じ通常Error。expiresAt == nowは正常解除 | 期限切れ行の削除はcommitし、HTTP500、監査/lastUsedAt更新なし。null・未来・等号・過去をliteral methodと比較 |
| 保存失敗 | delete失敗で後続監査なし | 実PG BEFORE DELETE triggerで500・割当維持・監査0件 |
| 監査失敗 | 本家は削除後に非待機監査 | 実CHECK失敗で500・削除とlastUsedAtをrollback。既存Roleの同時監査契約を適用 |
| 通知失敗・commit結果不明 | 本家は非待機通知。新設計は確定状態と通知を区別する | commit後のイベント失敗でも204・監査を維持しlocal cacheは直ちに無効化。未知commit結果では通知/無効化なし |
| 同時解除 | 成功後の状態に対し未割当になる | Role/assignmentをロックし204と500が1件ずつ、保存監査1件 |
| 解除後の評価 | Role割当を材料とする資格・policy | 同一操作の評価メモを破棄し、次のHTTPも剥奪後の資格で拒否 |

fixtureの元ファイルとSHA256は [manifest](../../../../packages/backend-next/test/fixtures/role-unassign/manifest.json) に固定する。`RoleService.methods.ts.txt` はliteralなunassignメソッドとNotAssignedError宣言をclassへ収め、`ApiCallService.methods.ts.txt` はliteralな通常例外変換を抜き出したもの。endpointは全文を保存する。source側はrepository・event・audit・時刻のdoubleを用い、新実装とは独立した同じ初期行から状態、last-use、actor/info、イベントを比較する。全本家Nest HTTP/PGを起動した比較ではない。

正常解除では保存・lastUsedAt・監査を同一transactionで確定し、通知はその後に待機する。[既存Role設計](../../specs/2026-10-16-role-policy-update-design.md) の同時監査・commit後通知失敗の扱いを適用する。本家の非待機lastUsedAt/auditによる部分確定を新しい保証として再現しない。期限切れ掃除だけは本家の「削除済みで500」を維持するため、削除のcommit後に業務側から通常Errorを投げる。

通常HTTP compositionへ登録する。業務コードはHTTP/ORM/Redis型を持たず、TypeORM adapterは同じprimary transaction内で現在の認可材料を読む。自操作の評価とlocal assignment cacheをcommit後に無効化し、既存内部イベントで他プロセスへ通知する。通知欠落時の有限TTLは既存のRole材料契約を維持する。新通知型やqueueは追加しない。

## 再現

専用Compose `role-unassign-313`（PG55473 / Redis56473）を使用。既存misskey-infraへは接続しない。Node v26.13.1 / pnpm 12.9.1。

```sh
pnpm install --frozen-lockfile --offline --filter backend-next...
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/role/unassign-source.test.ts test/unit/role/crud-source.test.ts test/unit/role/material-cache.test.ts
BACKEND_NEXT_TEST_DB_PORT=55473 BACKEND_NEXT_TEST_REDIS_PORT=56473 pnpm --filter backend-next test:integration test/integration/role-unassign.test.ts test/integration/role-crud.test.ts test/integration/role-materials.test.ts
node scripts/check-shipping.mjs --base ed9823a42a29f414bd42ba20a3091f52a0b298a7
```

この環境のグローバルpnpmは実行前のstore lockがread-onlyで失敗したため、同版の `/tmp/463-pnpm-cli/package/pnpm --config.verifyDepsBeforeRun=false` を使用した。最初のテスト収集は未ビルドmisskey-reversiで失敗し、workspaceのbuildで解消。未登録状態は19件がHTTP404で失敗し、接続後は成功した。既存の本家migrationでpg並行queryのdeprecation warningが出る。

検証結果（2026-12-10）: build/typecheck PASS、近傍単体51件 PASS（新規unassign17件）、実依存49件 PASS（新規unassign20件＋既存CRUD22件＋材料7件）。変更ファイルlint・SPDX・locale safetyはPASS。旧backendのAPI型再生成と追加migration/schema検査は、旧API定義・Entity・migrationを変更していないため対象外。

独立レビューで、割当読取が期限を跨ぐ場合の時刻取得位置と、全HTTP route一覧の更新漏れを修正した。修正前の2失敗を確認し、修正後はRole近傍＋通常HTTP compositionの単体79件 PASS（新規unassign18件）。解除の時刻は本家service入口と同じく割当読取前に取得し、読取中に期限を跨いでも判定を変えない。

対応表は修正後の実装 `25ffbaf4396a34fe403bc4d3952c1fa690c02cb0` を参照する。[有限の旧入力差分](unassign-predecessor.json)を既存projectorへ登録し、以前のcreate/delete監査などの証拠を再測定へ読み替えず復元する。旧入力・監査・CRUD・parallel検証47件、Role関連契約46件、inventory --checkはPASS。修正後build/typecheckと新規実依存20件も再実行PASS。独立レビューの実装上の未解消指摘は0件。ローカルCodeRabbitは初回に追跡済み7ファイルだけを検査して指摘0件であり、新規ファイル全体のレビューと区別する。
