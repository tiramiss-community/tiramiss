# User list 管理の最初の slice — #309

固定本家は `misskey-dev/misskey@8e07cf085adf7009583d234a208e30436f020e26`、fork作業基点は `43876fca66`。`backend-upstream/upstream-sync.json` の固定元も同じ本家SHAで維持し、同期対象は変更しない。親 #187・全体 #114 の初期範囲に従い、今回は通常の `POST /api/users/lists/create`・`update`・`delete` を移植する。#309 自体は未完了で、show/list/favorite/unfavorite・UserListFavorite同期が残る。membership変更・公開複製・proxy followは #312、TLは別sliceの担当である。

作成は認証実行者の所有行数と現在のRoleポリシー `userListLimit` を比較し、nameを保存する。非公開のDB既定値を保持する。更新と削除はリストID・認証実行者IDの両方で所有を確認し、他人の公開リストにも操作を許可しない。名前と公開値の片方だけの更新は他方を保持する。作成・更新応答は取得済みリストとmembershipのuserIdから純粋に描画し、削除は204空応答になる。既存membershipの削除cascadeも実PGで確認する。

本家と同じくcreateだけ移行済アカウントを拒否する。凍結→移行済→scope→入力の順で、update/deleteは移行済でも所有操作を許す。`listId`だけのupdateは本家のRepository.updateと同じTypeORM `UpdateValuesMissingError` により500となり、既存行は保持する。独自のno-op成功や上限の同時実行transactionは追加しない。本家 `models/_.ts` の `miRepository.insertOne` はinsert後に識別子で再取得するため、新adapterも同じ取得境界を保つ。

## 比較の入力と限界

`source-probe.mjs` は固定Git objectから3 endpointのliteral callback/schema/metaと `UserListEntityService.pack` を抽出する。各ソースのGit blobとSHA256、25ケースの入力hashを `observations.json` に記録する。Repository・RoleService・ID時刻は `corpus.json` に記載したdoubleであり、本家full Nest HTTP・PG・Role cacheの実行結果ではない。空updateのdoubleは実TypeORMの例外を使い、その実DB挙動も新実装側で照合する。固定元更新のbatchではなく既存の固定機能を初めて移植するsliceであり、本家コミット範囲・既存carry行・リリース判定を更新しない。

新module単体25件で結果・保存・membership・固有エラーを固定期待値と比較し、通常listening HTTP/実PG25件で22の非障害入力とcredential/scope/凍結/移行済順序・assigned Role上限・空update/テーブル障害を検証する。時刻と乱数IDだけを正規化する。HTTPのエラー診断UUID・内部例外文言、本家full server、read replica遅延は測定していない。source probeの3障害ケースはunit比較で確認し、実PGではテーブル不在による500と保存保持を別に検証する。

## 検証

Node 26.13.1 / pnpm 12.9.1。独立worktreeの依存、Compose project `tira-list309-dec4c`、PG61432/Redis61379を使用した。

```sh
pnpm install --frozen-lockfile --filter backend-next...
BACKEND_NEXT_TEST_DB_PORT=61432 BACKEND_NEXT_TEST_REDIS_PORT=61379 docker compose -p tira-list309-dec4c -f packages/backend-next/compose.test.yml up -d --wait postgres redis
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
node docs/superpowers/compatibility/user-lists/source-probe.mjs --check
pnpm --filter backend-next test test/unit/user-lists.test.ts test/unit/composition/http-app.test.ts test/package-imports.test.ts
BACKEND_NEXT_TEST_DB_PORT=61432 BACKEND_NEXT_TEST_REDIS_PORT=61379 pnpm --filter backend-next test:integration test/integration/user-lists.test.ts
node scripts/backend-contract-inventory.mjs --check
node --test scripts/*contract*.test.mjs
node scripts/check-shipping.mjs --base 43876fca66
```

結果はbuild/typecheck PASS、source25・unit/composition/import53・HTTP/PG25 PASS。最初の実HTTP実行は専用port指定漏れでECONNREFUSEDとなり、指定後のfixture不足（Meta行・Role時刻）を補って再実行した。既存のpg並行query非推奨警告が出る。旧backend API定義・Entity・migrationの変更はないため旧backend用型生成とmigration検査は対象外。共有HTTP組み立てとroute assertionの追加は有限の `predecessor.json` で既存測定入力へ戻し、過去のreceiptや測定値を変更しない。

CHANGELOG候補: backend-nextでユーザーリストの作成・名前/公開設定の更新・削除を通常APIから利用可能にする。
