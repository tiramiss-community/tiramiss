# 管理用 DB・サーバー統計 (#544)

固定本家 `8e07cf085adf7009583d234a208e30436f020e26` の3 APIを通常 HTTP compositionへ接続する。`admin/get-index-stats` と `admin/get-table-stats` は管理者、`admin/server-info` はモデレーター以上を要求し、それぞれ固有の `read:admin:*` scopeを維持する。共通gateが現在のRole・停止状態・資格とscopeを入力検証より先に判定する。

索引は `pg_indexes` の全列を保持する。テーブルは本家のcatalogue queryを保ち、`reltuples` の推定値（未ANALYZEの -1を含む）を十進整数へ変換し、`pg_total_relation_size` のbyte数を返す。名前が重複するschema、view等の対象範囲も本家queryに従い、独自schemaを除く追加filterは設けない。サーバー情報は先頭CPU・先頭filesystem、総memory byte、default network interface、Node/PostgreSQL/Redis版を返す。Redisのversion行欠落時はJSON上の `redis` fieldを省略する。取得失敗・CPU/filesystem配列が空の場合は本家と同様に内部エラーとなり、部分情報を返さない。

`source-probe.mjs` は固定Git objectのendpoint callbackをASTからそのまま抽出する。systeminformationのdynamic importだけを明示doubleへ差し替える。`observations.json` にcallback、元blob/hash、13ケースの取得SQL・結果/例外を記録する。DB空結果・権限失敗、Redis版欠落/取得失敗、システム取得失敗・空CPU/filesystemを含み、単体比較が新実装へ全ケースを接続する。

実依存試験は専用Compose `backend-next-admin544` の PostgreSQL18 / Redis8（DB `56444`、Redis `57444`）を使用する。各suiteはランダム名のDBとRedis prefixを作成する。通常HTTP33件で実トークンのroot/admin/moderator/一般/停止/期限切れRole、個別scope、Bearer優先、実catalogue結果と版情報、DB/Redis例外、空結果、ユーザー行と監査件数の保持を確認する。同じDB/Redisを使用する固定本家callbackと新HTTP結果を比較する。PostgreSQL関数のEXECUTE権限を専用transaction内で取り消し、組み込みの pg_read_all_stats ロールで本家と新HTTPが同じ権限不足を返すことも確認する。transactionはrollbackし、接続を解放する。

OS・systeminformationは両経路とも固定doubleである。本家のNest HTTP全体を起動した比較や実OS障害の発生は主張しない。認証/認可は既存共通gateの実HTTP試験で確認し、本家callback抽出には含めない。chart収集と親 #194/#114 の完了を意味しない。

```sh
node docs/superpowers/compatibility/admin-stats/source-probe.mjs
pnpm --filter backend-next test test/unit/admin-stats
BACKEND_NEXT_TEST_DB_PORT=56444 BACKEND_NEXT_TEST_REDIS_PORT=57444 pnpm --filter backend-next test:integration test/integration/admin-stats.test.ts
pnpm --filter backend-next... typecheck
pnpm --filter backend-next... build
node scripts/backend-contract-inventory.mjs --check
node scripts/check-shipping.mjs --base db4ddace2e
```

実測: source13・unit15・HTTP/PG/Redis33 PASS。typecheck PASS。旧 `packages/backend` のAPI定義・Entity/migration・localeは変更していないため、旧backend向けのAPI型生成・migration検査は対象外。
