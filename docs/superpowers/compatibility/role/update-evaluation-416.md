# CRUD・既定 policy 更新後の評価 (#416 の限定範囲)

親 #181、全体 #114。新実装の測定基準は develop `2f1097b581`。
比較基準は固定本家 `misskey-dev/misskey@8e07cf085adf7009583d234a208e30436f020e26`。
#414 / #415 の完了済み更新経路を既存の評価へ接続する。製品コード・API・Entity・migration の変更はない。

## 追加した証拠

`packages/backend-next/test/acceptance/role-update-evaluation.test.ts` は専用 PostgreSQL / Redis、全 migration、実 token と listening HTTP を使い、通常 `createBackendHttpApp` へ送信する。別 runtime の温まった Role 材料 cache と自 runtime の双方で、次の新しい評価操作を確認する。

| 対象 | 入力・観測 |
| --- | --- |
| 全19条件 | `admin/roles/create` で保存した条件式を評価し、`update` で同じ式を `not` へ置換して反転、`delete` 後に適用が消えることを確認。User は固定本家 probe と同じ属性・件数、ID由来の作成日時から10秒後を明示する。created条件の等号はfalse、件数の等号はtrue。保存した式・削除行も別DB読取で確認する。作成前に両runtimeを温め、各更新後に材料cacheの定義/式/削除を直接確認し、policy結果がfalseのままの操作でも古い定義が残らないことを区別する |
| 条件の非連鎖・期限 | createした条件付きRoleを参照する `roleAssignedTo` は連鎖しない。別の既存手動割当を参照する条件付きRoleは期限直前に一致し、等号で不一致。温まった材料でも期限行を削除しない |
| 全39 policy | 共通 `policy-defaults.json` の全キーを読み、priority=1のRole作成→priority=2/useDefaultのRole作成→HTTP既定policy置換→既定値の再置換→上位Roleの通常override更新→上位・下位Role削除を評価する。boolean全件、numeric全件、chat、file typesがそれぞれ基本値・優先度選択・override・復帰を通る |
| root・file上限・匿名 | rootも通常policyを受ける。ログイン済みは `20 MiB - 1 byte` を19MBへ切り下げて適用し、匿名は31MBの基本値と未trim配列を保持する。既定値の再置換も、作成済みuseDefault Roleへ次操作で反映する |
| 操作内メモ | 更新前に評価済みの操作は、既定policy変更・Role作成/更新/削除後も以前の結果を保つ。新操作は更新済みの結果を得る |
| 実際の次API操作 | privateな条件付きmoderator Role作成の次に、一般tokenの `admin/roles/list` が403→200へ変わる。Role削除後は403へ戻り、rootは200を維持する。資格付与がcanInviteを特別値にしないことも確認する |

期待値は既存[互換性契約 §3–4](../../specs/2026-10-17-role-compatibility-contract.md)、[固定本家probe](reference-role.unit.ts)、[39既定値](policy-defaults.json)を再利用する。19条件の入力・期待値はprobeの各typeの最初のケースに対応し、manualの論理IDだけ投入済みIDへ置換する。policy集約規則も既存probeと契約に従う。本家の新たなfull server/PG実行や、新たなsource抽出の結果ではない。#414 のliteral create/delete/schema比較と #415 のliteral default更新比較は、それぞれの既存資料を引き継ぐ。

## 実行

Node v26.13.1 / pnpm 12.9.1。専用 Compose `backend-next-416-dec8`、PG55416 / Redis56416、ランダム専用DB・prefix・internal host topicを使う。ユーザー用環境は使わない。独立checkoutへ固定lockfileでoffline installした。最初のupstreamのみのbuildでは未buildのworkspace `misskey-reversi` が解決できず、その後依存順の `backend-next... build` を実行した。

```sh
pnpm --filter backend-next... build
pnpm --filter backend-next typecheck
pnpm --filter backend-next test test/unit/role
BACKEND_NEXT_TEST_DB_PORT=55416 BACKEND_NEXT_TEST_REDIS_PORT=56416 pnpm --filter backend-next test:acceptance
node scripts/check-shipping.mjs --base 2f1097b581
```

Role受け入れ用configへ `test/acceptance/` の新規ファイルを追加し、CIの既存acceptance stepで実行する。結合configは変更しない。

実測: build / typecheck PASS、近傍Role unit 181件/15ファイル PASS、Role acceptance 87件/3ファイル PASS（追加22件）。inventory --check PASS。変更2 TSファイルのlint・SPDX・locale safety PASS。pgの同一client並行query非推奨警告は既存のもの。旧backendのAPI型再生成・schema/migration追加検査は対象外。

独立レビュー後の再検証: 条件結果が変わらない作成/削除でも定義cacheの更新を識別し、上位Roleは下位Roleと異なる値へ更新してordinary/root双方のoverrideと削除後の復帰を確認した。typecheck、acceptance87件、browser-controlの既存履歴契約3件がPASS。結合configを元のbytesへ戻し、専用acceptanceディレクトリで収集するため、既存の履歴hashを変更しない。

## 残範囲

#416 は引き続き部分完了。#313 の割当/解除APIは未実装であり、今回の割当は準備用DB投入である。そのAPIの保存・監査・通知から19条件/39policy・資格への次操作反映は、#313実装後に追加比較する。

`capability:roles` と親 #181 / #114 のstatusはpartialのまま。各policyを利用する他ドメインの実処理、未完了Role API全単位、所属一覧 #351 を完成扱いしない。rootUserIdの変更経路も今回の対象ではない。HTTP更新からの評価までを示す限定証拠であり、Drive実uploadや全policy consumerの動作証明ではない。既存の承認済みtransaction/audit差異・cache/通知境界を維持する。
