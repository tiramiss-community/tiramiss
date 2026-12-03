# Role 管理監査 #547 — create/delete の証拠

親 #194、操作の所有者 #181。新実装の固定基準は `6a8fba2ff88d5d6c90109568f177d6db4a5aeec4`（PR #685 マージ後）、本家は `misskey-dev/misskey@8e07cf085adf7009583d234a208e30436f020e26`。#414 は PR #678 でマージ済み。2026-12-03 の GitHub 読取と固定基準の登録・公開型・実装を確認したところ、#313 は OPEN で assign/unassign の操作・監査接続が無いため、#547 全体は未完了のままにする。

## 比較対象

| 操作 / 条件 | 本家の根拠 | 新実装の実測 |
| --- | --- | --- |
| createRole 成功 | RoleService.create の保存後の `log(moderator, 'createRole', { roleId, role })` | root / administrator / scope付きtokenで HTTP 200。保存済み監査が1件、actor/type/info全体が literal method の記録と一致 |
| deleteRole 成功 | RoleService.delete の削除後の `log(moderator, 'deleteRole', { roleId, role })` | 同3資格で HTTP 204。追加監査1件、削除前 snapshot と actor/type/info全体が literal method と一致 |
| 無権限 | create/delete endpoint の requireAdmin と write:admin:roles（既存 `crud-source.test.ts` が固定 meta と比較） | moderator / 一般 / 凍結 / 期限切れ管理者 / readScope の両操作は403、監査0件、Role全行不変 |
| 不存在 | delete endpoint の noSuchRole。create は既存対象を取得しない | 未知Role削除は400・固定error ID、監査0件。作成の不存在条件は該当なし |
| Role保存失敗 | create/delete の await repository write が失敗すれば log に到達しない | 実PGの BEFORE INSERT / DELETE trigger で書込を拒否。HTTP 500、監査0件、Role全行不変。literal method の repository 拒否でも記録0件 |
| 監査保存失敗 | 本家は保存後に非待機log | 実PGの監査CHECK制約で両操作を拒否。HTTP 500、監査0件、Role全行不変。既存承認差異として確認 |
| assignRole / unassignRole 全条件 | RoleService の対応操作 | 未実装・未検証。#313 の実操作が必要で、今回の create/delete 成功を転用しない |

`role-audit.test.ts` は既存 [#414 fixture manifest](../../../../packages/backend-next/test/fixtures/role-crud/manifest.json) の SHA256 と本家SHAを確認し、create/delete の literal methods を TypeScript から実行する。source側は repository・ID・event・log を double にした監査呼出の観測で、本家 full Nest HTTP / PostgreSQL / 非待機監査保存の実測ではない。成功時のrepository doubleは新実装の実PG保存行を返し、比較対象を actor・監査種別・保存snapshotの投影に限定する。Role保存値自体の独立検証は既存 #414 の入力/source/CRUD suite が所有し、今回も近傍を再実行した。

新実装側は通常 Role HTTP composition、実token認証、実migration適用済みの分離PG、専用Redisを使う。Role保存・監査と actor を HTTP 経由で検証する。trigger と CHECK はテスト専用DBだけに追加し、次ケースの前に解除、最後にDBを削除する。監査件数は全種別を読み、余分なログも拒否する。

監査保存失敗時の rollback と、HTTP成功時点で監査が確定済みである点は、[#414の境界](../role-crud/README.md)と[承認済みRole契約 §7](../../specs/2026-10-17-role-compatibility-contract.md#7-意図的な差異の期待値)を維持する。新たな永続化・復旧保証は加えていない。通知・cache・未知commit結果は既存 #414 の検証を引き継ぎ、今回の監査の新規証拠と区別する。

## 再現と結果（2026-12-03）

Node v24.17.0 / pnpm 12.9.1、専用 Compose `backend-next-audit-547`（PG57447 / Redis58447）。独立 checkout に lockfile固定で依存を入れ、backend-upstream / misskey-reversi をビルドした。初回の共有依存での試行は native ABI mismatch / 古い成果物・不足依存によりテスト収集前に失敗し、共有依存は変更せず独立installとNode24で解消した。独立側re2 1.27.0には同版の既存Node24 native成果物をコピーした。

```sh
pnpm --filter backend-upstream build
pnpm --filter misskey-reversi build
pnpm --filter backend-next typecheck
pnpm --filter backend-next test test/unit/role/crud-source.test.ts
BACKEND_NEXT_TEST_DB_PORT=57447 BACKEND_NEXT_TEST_REDIS_PORT=58447 pnpm --filter backend-next test:integration test/integration/role-audit.test.ts test/integration/role-crud.test.ts
```

実測: typecheck PASS、固定source/入力単体26件 PASS、実PG/Redis/HTTP35件 PASS（新規監査13件＋既存CRUD22件）、失敗0・skip0。既存pg並行query deprecation warningを出す。コマンドの出力と入力hashは [evidence.json](evidence.json) と [verification.txt](verification.txt) に記録する。source単体26件は初回Node26での実行であり、実依存35件・typecheckのNode24実行とは区別する。runtime変更はない。

今回の証拠で createRole / deleteRole の2種別だけを `verified` とする。assignRole / unassignRole は `not_implemented` を維持し、#547 / #181 / #194 / #114 の完了や本番切替承認を主張しない。#313 実装後、割当・解除の成功・無権限・不存在・保存失敗を同じ監査観点で実測し、#547へ集約する。

対応表更新は実測のコミット `e0ff8d413eea887e138f31bf83a629e3d3581acc` を参照し、2種別だけを変更する。[有限の旧入力差分](predecessor.json)を既存projectorへ登録し、過去のCRUD/Role/監査証跡を再測定へ読み替えず復元する。対応表・証拠bindingの42件、公開Roleの4件、既存監査の4件とinventory --check・最終shippingがPASS。結果は[metadata-verification.txt](metadata-verification.txt)を参照する。
