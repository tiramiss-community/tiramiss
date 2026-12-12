# Database review guidelines

migration・entity に加え、SQL / クエリ / スキーマに触れる変更をレビューする人 (人間・AI) 向け。

[Review guidelines](README.md)

## 検証環境

- **[Critical]** 旧 backend のテスト・migration 手順で、指定 YAML の存在と [実際に読み込まれる設定](../contributing/backend.md#接続先の-db) を確認し、専用 DB への接続を確かめている。テストでは Redis とポートの競合も確認する。 → [Testing](../contributing/testing.md#things-to-know-about-the-test-database-and-config)

## entity

- **[Critical]** エンティティの `@Entity` / `@Column` / `@Index` などで DB スキーマに関わる定義 (テーブル・列・型・制約・インデックス) を変えたら、同じ PR に対応する DDL を持つ migration がある (`select: false` など実行時の設定だけの変更は対象外)。migration が無いままデプロイすると、テーブルや列が存在せず実行時エラーになる (CI の `pnpm --filter backend check-migrations` も pending DDL として検出する)。 → [backend.md](../contributing/backend.md#migration作成方法)
- **[Minor]** denormalize した列 (他テーブルの値を複製した列) は `@Column({ comment: '[Denormalized]' })` を付け、migration にも対応する `COMMENT ON COLUMN ... IS '[Denormalized]'` がある。

## SQL / TypeORM のクエリ

- **[Major]** 新しい行の追加に Repository の `save()` ではなく `insert()` を使っている (#6441)。 → [backend.md](../contributing/backend.md#insertするときにはsaveではなくinsertを使用する)
- **[Major]** クエリビルダで、異なる値を同じ名前のプレースホルダに渡していない (同じ値を複数箇所で参照するのは問題ない)。ループ内で `orWhere(':type = ...', { type })` のように同名を使い回すと最後の値で上書きされ、結果がおかしくなる。`type${i}` のように添字で一意にする。 → [backend.md](../contributing/backend.md#placeholder)
- **[Major]** 「NULL でない」の条件は `Not(null)` ではなく `Not(IsNull())` で書いている。`Not(null)` は期待どおりに動かない。 → [backend.md](../contributing/backend.md#not-null-in-typeorm)
- **[Major]** `null` になり得るパラメータを `col = :param` に渡していない。`col = NULL` はどの行にも一致しないので、`null` のときは `col IS NULL` に SQL を出し分ける。 → [backend.md](../contributing/backend.md#null-in-sql)
- **[Major]** raw SQL やクエリビルダの文字列条件で `IN (:...ids)` に空配列が渡り得る箇所では、空のときにクエリを発行しない (または SQL を出し分ける) 分岐がある。`IN ()` は不正な SQL になる (TypeORM の `In([])` は `0=1` に変換されるので対象外)。 → [backend.md](../contributing/backend.md#-in-sql)
- **[Major]** NULL の行も一致させる必要がある `IN` 条件では、`OR col IS NULL` などで NULL を明示的に扱っている。`IN` だけでは NULL の行が一致しない。 → [backend.md](../contributing/backend.md#null-in)
- **[Major]** SQL 内の配列要素アクセスは 1 始まりで書いている (先頭要素は `[1]`。`[0]` は先頭ではない)。 → [backend.md](../contributing/backend.md#配列のインデックス-in-sql)

## スキーマ変更 (enum・列・制約)

- **[Critical]** 既存行のあるテーブルに `NOT NULL` 列を足すときは、`DEFAULT` を付けるか、「nullable で追加 → `UPDATE` でバックフィル → `SET NOT NULL`」の 3 段にしている。`DEFAULT` 無しで足すと既存行を埋められず `ALTER TABLE` が失敗する。
- **[Critical]** enum に値を足す `ALTER TYPE ... ADD VALUE` (値を足すだけの変更で `migration:generate` が出力する) を使う migration では、足した値を同じ migration や同時に適用され得る後続の migration で使っていない。既定の 1 トランザクション実行 (`migrationsTransactionMode: 'all'`) では、PostgreSQL がコミット前に追加した値を使わせないので migration が失敗する。値を使う必要がある場合や値の変更は「旧型を `RENAME` → 新型を `CREATE TYPE` → 列を `ALTER COLUMN ... TYPE ... USING "col"::"text"::"新型"` → 旧型を `DROP`」で書く。`ADD VALUE` の `down()` も同じ手順で型を作り直す (PostgreSQL に `DROP VALUE` は無い)。
- **[Critical]** enum 列の型を替えるとき (`ADD VALUE` の `down()` を含む)、列にデフォルトがあれば `ALTER` の前に `DROP DEFAULT`、後に `SET DEFAULT` を挟み、配列列は `TYPE "..."[] USING "col"::"text"::"..."[]` の配列キャストにしている。無いと型変更が失敗する。`migration:generate` は `ADD VALUE` の `down()` に `DROP DEFAULT` / `SET DEFAULT` を入れない。
- **[Critical]** enum から値を削除する変更では、その値を持つ既存行を先に削除または別の値へ `UPDATE` している。削除が重い・不可能なら値は残す。既存行が残ったままだと `USING` キャストが失敗する。 → [backend.md](../contributing/backend.md#enumの削除は気をつける)
- **[Critical]** 列のリネームが `ALTER TABLE ... RENAME COLUMN "old" TO "new"` で書かれている (down は逆向き)。`migration:generate` が `RENAME COLUMN` を出すのは、テーブルの列数が変わらず、名前・型・NULL 可否・UNIQUE が相手側と一致しない列がエンティティ側と DB 側に 1 つずつだけある場合に限られる。同じテーブルで列の追加・削除や別の列の型の変更を同時にする、複数の列を同時に改名する、といった場合は「旧列 DROP + 新列 ADD」を出し、そのまま使うとデータが消える。 → [backend.md](../contributing/backend.md#列名の変更)
- **[Major]** 大規模テーブルへの `CREATE INDEX` は `CONCURRENTLY` 対応を検討している。通常の `CREATE INDEX` は本番で長時間ロックし得る。 → [backend.md](../contributing/backend.md#create-index-concurrently)

## migration の書き方

- **[Critical]** 新規 migration は `packages/backend/migration/` 直下の `.js` ファイルで、ESM 形式 (`export class ...`) で書かれている。`ormconfig.js` は `migration/*.js` だけを読み、backend は `"type": "module"` なので、`.ts` や CommonJS では読み込まれない (`migration:generate` / `migration:create` は `-o --esm` 付きで生成する)。 → [backend.md](../contributing/backend.md#migration作成方法)
- **[Critical]** `CREATE INDEX CONCURRENTLY` を使う migration は、環境変数 `MISSKEY_MIGRATION_CREATE_INDEX_CONCURRENTLY` で `CONCURRENTLY` の有無を切り替え、有効時は class の `transaction` を `false` にし、環境変数が未設定 (既定) のときは `up()` と `down()` の両方が通常の `CREATE INDEX` / `DROP INDEX` で動く。transaction 内で実行すると `CREATE INDEX CONCURRENTLY cannot run inside a transaction block` で失敗する。 → [backend.md](../contributing/backend.md#create-index-concurrently)
- **[Minor]** クラス名 (`name` プロパティがあればその値) の末尾 13 桁のタイムスタンプがファイル名先頭の 13 桁と一致し、既存の migration と重複していない (TypeORM は `name`、無ければクラス名で実行済みかを判定する)。
- **[Major]** `migration:generate` の出力に、この PR の変更と無関係な DDL (ローカル DB との差分など) が残っていない。 → [backend.md](../contributing/backend.md#接続先の-db)
- **[Major]** migration 内の `UPDATE` によるバックフィルは冪等に書かれている (既定値を入れるだけなら `UPDATE ... WHERE col IS NULL`)。複数回実行されても結果が変わらない。
- **[Major]** 巨大テーブルの全行 `UPDATE` や、巨大テーブルへの `SET NOT NULL` (全行スキャン) を含む場合、長時間ロックへの対処 (バッチ分割・別運用など) が PR で説明・相談されている。
- **[Minor]** `DROP ... IF EXISTS` は、対象が条件付きでしか存在しないと分かっている場合だけに使っている。無闇に付けると本来検出すべき不整合を隠す。

**指摘しないこと:**

- `name` プロパティが無いこと、クラス名が PascalCase でないこと
- 対象が条件付きでしか存在しない DROP (例: `CONCURRENTLY` 対応の migration の `DROP INDEX IF EXISTS`) に `IF EXISTS` が付いていること

## migration の down()

- **[Critical]** スキーマを変更する migration の `down()` が、`up()` のスキーマ変更を逆順に巻き戻している (列追加 ↔ 列削除、テーブル作成 ↔ 削除、FK 追加 ↔ 削除、インデックス作成 ↔ 削除、残る列に付けた `COMMENT ON COLUMN` の復元が対になっている)。`pnpm migrate` → `pnpm revert` → `pnpm migrate` が通る状態である。 → [backend.md](../contributing/backend.md#接続先の-db)
- **[Major]** enum から値を外す方向の `down()` は、その値を使う既存行を先に `UPDATE ... SET "type" = '<代替値>' WHERE "type" = '<消す値>'` で退避してから型を替えている。退避しないと `USING` キャストが失敗し巻き戻せない。 → [backend.md](../contributing/backend.md#enumの削除は気をつける)
- **[Major]** 元の値に戻せないデータ移行 (情報が失われる変換) では、`down()` に戻せない旨のコメントがあり、少なくともスキーマは巻き戻している。

**指摘しないこと:**

- 「nullable で追加 → バックフィル → `SET NOT NULL`」や JSONB / 配列列の追加の `down()` が `DROP COLUMN` だけであること
- スキーマを変更せずデータだけを不可逆に修復する migration で、`down()` が戻せない理由のコメントだけであること
