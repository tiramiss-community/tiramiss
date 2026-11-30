# 招待コード（#393）

固定本家 `8e07cf085adf7009583d234a208e30436f020e26` の `invite/create`・`delete`・`limit`・`list`、`registration_ticket`、InviteCode 表示と招待コード生成を通常 HTTP に接続する。親 #179、全体 #114、signup の消費・保留登録は未完了。公開 API schema を旧 backend で変更しておらず、misskey-js 再生成は対象外。

`corpus.json` の56ケースを、本家の完全な endpoint、InviteCodeEntityService、QueryService、IdService、generateInviteCode/secureRndstr と `models/_.ts` の実際の `miRepository.insertOne` へ渡す。`source-probe.mjs` は Git オブジェクトを固定して TypeScript を transpile し、Nest decorator と Endpoint の handler 登録だけを置き換える。Repository/QueryBuilder は専用実 PostgreSQL を利用する。資格・凍結・requiredRolePolicy・scope の gate は ApiCallService の該当する連続したコード断片を実行する。RoleService は明示 policy/権限 double、UserLite は identity double である。本家 full Nest HTTP、RoleService の cache と完全な UserLite の独立比較ではない。

新実装では listening HTTP と通常 composition、native/app 認証、専用 PG/Redis を使い、同じ56ケースと3件の資格・後続操作試験を実行する。UserLite は `{ id, username }` のみ正規化する。生成された ID と code の乱数 prefix は正規化し、時刻、期限、code の時刻 suffix、保存行と公開フィールドを比較する。別の generator 単体試験は固定 entropy と clock で本家の実出力そのものを比較する。

- canInvite、root/administrator の policy bypass、moderator の他人・使用済みコード削除、権限エラーと未知 ID。
- 上限0、残数の0 clamp、分単位の周期・期限、使用済み/期限切れの行も含む周期内件数、同一境界時刻の小さい/大きい ID suffix。
- 所有者だけの一覧、既定30と上限100、ID/日時の排他的境界、両境界、ID優先、日時0、入力不正。
- 同時作成では明示 count barrier で両要求に同じ残数を読ませ、本家と同じ上限超過を確認する。コード衝突は本家の entropy、新実装の insert 境界で同じ prefix を固定し、PG の一意制約により成功1件/500が1件になることと保存行を比較する。retry・transaction・追加ロックは導入しない。
- insert 失敗は行を残さない。保存は本家の insert→再読取と同じ境界を保ち、後の pack が失敗しても行を rollback しない。作成応答の createdBy/usedBy は null、一覧は関連ユーザーを表示する。
- suspended→policy→scope→入力の順序、read/write app scope、移行済みユーザーの許可、保存→limit/list→delete→limit を通常 HTTP で確認する。実 Role の canInvite override、期限切れ assignment と administrator bypass も確認する。

## 再実行

依存をこの worktree 内へ install し、backend-upstream を先に build する。共用 node_modules 経由の install はしない。

```sh
pnpm install --frozen-lockfile --filter backend-next...
pnpm --filter backend-next... build
BACKEND_NEXT_TEST_DB_PORT=25393 BACKEND_NEXT_TEST_REDIS_PORT=26393 docker compose -p tira-393 -f packages/backend-next/compose.test.yml up -d --wait postgres redis
BACKEND_NEXT_TEST_DB_PORT=25393 BACKEND_NEXT_TEST_REDIS_PORT=26393 BACKEND_NEXT_UPSTREAM_PATH=/path/to/pinned-upstream pnpm --filter backend-next test:integration test/integration/invites.test.ts test/integration/migrations.test.ts
pnpm --filter backend-next test test/unit/invite test/unit/composition/http-app.test.ts test/package-imports.test.ts
node --test scripts/invites-contract.test.mjs
```

通常 CI は保存した source 観測を使う。本家 checkout を指定すると同じ専用 DB で再実行し、観測全体の一致も検査する。意図的に corpus/probe を変更して再測定する時だけ `INVITES_WRITE_OBSERVATIONS=1` を併用する。`verification.json` は測定入力と生ログを固定し、失敗履歴も保持する。共有入力の履歴は `predecessor.json` の厳密な差分と hash で投影する。


## 独立レビュー後の追加比較

初回の実測入力・receipt は `archive/initial-inputs.json` と `archive/initial-verification.json` へそのまま保存し、生ログの意味を変更していない。追加の固定本家ケースでは、件数確認中に分境界を越えた場合の ID/期限/code suffix と、一覧 SELECT 後に usedBy の User を削除して ticket が CASCADE 削除される場合の応答を比較する。新実装は creator/usedBy を本家と同じ SELECT で JOIN し、その取得済み User を描画へ渡す。別の制御試験では SELECT 後の creator 名前更新も応答へ混ぜないことを確認する。時刻は count 境界・ID生成・期限計算・code生成それぞれで読み直し、単体試験は各評価点の時計も別々に進める。


### 保存直後の primary 読取（PR #667 review の同型修正）

招待の insert 直後の再取得も、既存 `readFromPrimary` を通して primary に保存された行を返す。通常の find / list / UserLite 読取は既存の接続先を維持する。WAL 再生を止めた read-only physical standby と pool size 1 で、補正済みコードを返すこと、通常 find には新規行が見えないこと、次の primary SQL が実行できることを検証する。既存の Note の保存後読取と同じ限定的な差異で、一覧全体へ新しい read-after-write 保証を追加しない。[Flash と共通の実測](../flash/review-corrections.json)と[有限な差分](../flash/review-component.json)に新しい入力を結び、旧 invite receipt の hash とログは変更しない。
