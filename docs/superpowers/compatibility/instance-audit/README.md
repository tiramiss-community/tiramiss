# Remote instance 管理監査 #551 — 停止・解除・管理メモ

親 #194、操作の所有者 #362 / #215。比較対象は固定本家 `8e07cf085adf7009583d234a208e30436f020e26`、新実装の基準は develop `e49ae62f78`。2026-12-04 に通常 HTTP root と実 token・専用 PostgreSQL / Redis で、既存の `admin/federation/update-instance` の監査保存を比較した。runtime の変更はない。

## 比較範囲

| 条件 | 固定本家の期待値と新実装の実測 |
| --- | --- |
| 停止 | 実効的に未停止の場合だけ `suspendRemoteInstance`、info は `{ id, host }`。既に停止していれば元の manual/gone/automatic 状態を維持し、追加監査なし |
| 解除 | manual/gone/automatic の停止状態から解除すると `unsuspendRemoteInstance`、info は `{ id, host }`。未停止からの同値更新は監査なし |
| メモ | 値が変わる場合だけ `updateRemoteInstanceNote`。対象 id/host と正確な before/after を保存。空文字・同値・省略を区別 |
| 同時更新 | 停止変更とメモ変更の監査を各1件保存。全監査行を読み、余分なログも拒否する。非待機保存の行順は契約にしない |
| actor | root / administrator / moderator / `write:admin:federation` token の全3操作で、完全な userId/type/info と件数を確認 |
| 無権限 | guest / 不正token / 一般 / 凍結 / 期限切れ管理者 / 権限不足token は各操作で401/403、監査0、全instance行は不変。事前に空にしたRedisキーは処理後も空 |
| 不存在・保存失敗 | 各操作で未登録hostと実PG UPDATE trigger拒否を検証。HTTP 500、監査0、保存行は不変。事前に空にしたRedisキーは処理後も空 |
| 監査保存失敗 | 各種別を実PG CHECK制約で拒否。HTTP 204とinstance更新は維持、監査0、診断1件。既存の本家相当の非待機境界を維持 |

新しい [instance-audit.test.ts](../../../../packages/backend-next/test/integration/instance-audit.test.ts) は既存の[固定本家59観測](../remote-user/instance-admin-observations.json)のうち update-instance の53ケースを実 HTTP/PG へ接続する。4停止状態 × boolean 3種 × メモ4種、IDN・host正規化・不存在・空更新・保存失敗を含む。生成された instance ID と actor ID だけを実DB値へ置換し、保存状態・完全な監査info・件数を期待値と照合する。source の read failure double の1ケースは実DBでの同じ障害を注入していないため再生対象から除外する。refresh は監査対象操作ではなく、既存 #362 の範囲に残す。

source probe は固定Git objectの endpoint callback と `UtilityService.toPuny` を実行し、repository・監査・metadata は double、空更新だけ実 TypeORM の SQL生成を使う。今回 probe `--check` と consumer60件を再実行し、既存観測が現在の固定sourceと一致することを確認した。本家 full Nest HTTP / PG、非待機監査の実保存失敗を実測した証明ではない。保存失敗時に監査へ到達しない source の共通 await 境界を、新実装では3操作それぞれの実PG失敗で確認する。

## 実行と結果

Node v24.17.0、専用 Compose `backend-next-audit-551`（PG57451 / Redis58451）。共有済み lockfile 固定依存を読取り利用し、workspace 参照は隔離worktreeへ接続、`backend-upstream` を現在のソースから tsc と tsc-alias でビルドした。最初の借用成果物による型検査は RetentionAggregation が古く失敗し、ローカル再ビルド後に解消した。tsc-alias 実行前と Reversi 依存リンク不足による収集失敗も解消してから全実依存テストを再実行した。

```sh
UPSTREAM_ROOT=/home/osamu/develop/tiramiss node docs/superpowers/compatibility/remote-user/instance-admin-source-probe.mjs --check
# packages/backend-next で実行
node node_modules/vitest/vitest.mjs run --config vitest.config.ts test/unit/federation/instance-admin.test.ts
BACKEND_NEXT_TEST_DB_PORT=57451 BACKEND_NEXT_TEST_REDIS_PORT=58451 node node_modules/vitest/vitest.mjs run --config vitest.integration.config.ts test/integration/instance-audit.test.ts test/integration/instance-admin.test.ts
node ../../node_modules/typescript/bin/tsc6 --noEmit -p tsconfig.json
node ../../node_modules/typescript/bin/tsc6 --noEmit -p tsconfig.test.json
```

PASS: source59観測、consumer60件、新監査92件＋既存管理26件＝実依存118件、production/test型検査。実依存テストは既存の pg 同時query deprecation warningを出す。[実行ログ](verification.txt)と[入力hash](evidence.json)を保持する。shipping の lint・SPDX・locale safety は提出差分で再検証する。変更対象はテストと証跡だけなので CHANGELOG 候補はない。

今回検証した3種別だけを `verified` とする。SystemWebhook の create/update/delete は #350 の実装待ちで未実装・未検証のまま。#551 / #194 / #114 全体は未完了であり、#547 の assign/unassign は引き続き #313 が所有する。監査証明を業務操作全体や切替承認へ拡張しない。既存の #362 証跡は当時の入力と結果として維持する。
