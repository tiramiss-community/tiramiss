# #349 通報保存・管理一覧・モデレーションノート

固定本家は `8e07cf085adf7009583d234a208e30436f020e26`。本家の `AbuseReportService.report/update`、`AbuseUserReportEntityService.pack/packMany` と管理 API 2 本を、ハッシュ確認済みの source から実行する。比較に使う repository・query・監査 insert は実 PostgreSQL で動く。本家側の検証は固定 callback、認可 gate、純粋 pack と実 DB を組み合わせ、新実装は listening HTTP から実 DB/Redis まで通す。時計・ID 生成、ユーザー表示の外部材料および通知配送先には限定したテスト用依存を使う。

- 保存口 `MiAbuseReportWriter` はローカル通報と受信 Flag の呼び出し元が解決済みの ID、host、comment を受ける。全 ID を先に割り当て、行ごとに保存して入力順で保存済み行を返す。2 件目が外部キー違反で失敗したときは 1 件目が残り、3 件目は試行しない。本家の通知呼び出しは全行成功後に到達する。呼び出し元は失敗時に先行行を考慮して再試行する必要がある。
- `admin/abuse-user-reports` は実トークンでモデレーター以上と `read:admin:abuse-user-reports` を評価する。host の絞り込みは各通報に保存された host を使う。状態は既知の 2 値に限って絞り込む。ID 優先の排他的カーソル、日時カーソル、昇降順、limit と匿名 `UserDetailedNotMe` の報告者・対象・任意の担当者を比較する。
- `admin/update-abuse-user-report` はモデレーター以上と本家の `write:admin:resolve-abuse-user-report` を評価する。未知の通報は 404、既存行でノートを省略すると TypeORM が空の更新を拒否して 500 になる。空文字は変更として保存し、値が変わった場合にだけ `updateAbuseReportNote` に旧行、旧値、新値を記録する。監査は応答から独立して動き、新実装は失敗を診断して終了時に待ち合わせる。固定本家と同じく、通報の存在確認後に行を再検索する。検索の間で行が更新された場合は再検索時の行を監査の旧値とし、削除された場合は内部エラーを返して監査を書かない。監査 ID の時刻は保存が完了して監査を投入する時点で決まる。行ロックで更新を待たせ、保存後の ID と監査一覧の日時カーソルを比較した。再検索以降の同時更新順と本家全体の HTTP 起動は未比較。
- Entity のコピーは既存の upstream migration 履歴を利用する。固定 source との一致と、専用 DB の migrate・履歴検査・schema 検査を確認する。

ローカルの HTTP 入り口はアカウント領域、受信 Flag の解析・認証は #195 が所有する。通知配送 #355/#356 は成功後の接続を扱い、解決 #447 と転送 #536 は保存済みの通報に対する別操作を扱う。親 #194/#114 の完了判定には各作業の実装と比較が残る。

## 再現

専用 PostgreSQL と Redis を用意し、必要に応じて `BACKEND_NEXT_TEST_DB_PORT` と `BACKEND_NEXT_TEST_REDIS_PORT` を指定する。

```sh
pnpm --filter backend-upstream sync:check
pnpm --filter backend-upstream test
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/package-imports.test.ts test/unit/composition/http-app.test.ts
pnpm --filter backend-next test:integration test/integration/abuse-reports.test.ts test/integration/migrations.test.ts
```

実測は同期テスト 5 件、局所単体・公開 Entity 入口 28 件、実 HTTP/DB 34 件、migration/schema 6 件が成功。共通チェックも PASS。
