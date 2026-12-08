# アンテナ管理 #314

固定本家 `8e07cf085adf7009583d234a208e30436f020e26`、fork 基準 `85aef2b879a6676dfca4f9bb036036814464a232`。
通常 HTTP の `antennas/create/update/delete/show/list`、所有者制限、Role の antennaLimit、keyword と参照 list の検証、既定値と描画を実装した。新たな appender・producer・購読基盤は追加していない。

`source-probe.mjs` は固定 Git オブジェクトの5 endpoint の callback / meta / paramDef と AntennaEntityService.pack を実行し、37入力の応答・エラー・保存結果・internalイベントを `observations.json` に記録する。Repository・Role・publisher・ID/時刻は明示した double。IDの日時解析と本家全HTTPサーバー/PGの実行比較は含まない。insert既定値は同期Entityに合わせ、実PG検証でも確認する。

新実装の単体41件と通常composition27件、既存producer/lifecycle回帰を合わせた単体223件、実HTTP/PG61件（管理37件と既存producer24件）を確認。後者は32入力の保存・応答比較、認証/認可/移行制限、割当Roleによる上限変更とcount待機中の期限切れ、DB障害、publish失敗後の確定結果・未完了drain・3種の診断、および別々の通常HTTP子プロセス2個でアンテナ作成→更新→削除と次投稿のRedis timeline照合まで含む。応答createdAtが応答IDの復号結果と一致することを各描画で確認し、生成IDと更新時刻は実時刻を検証してから比較用固定値へ正規化する。Role判定はfacts取得後、作成/更新時刻は保存直前に取得する。2子processのwarm-upは既存barrierアンテナへの投稿照合で完了を確認し、否定検査は投稿を受理した子processの正常終了・post-save drain後に行う。既存メモリ一覧・pub/subの非同期・cold fetch競合・再購読動作は維持する。通知送信失敗は診断してdrainし、保存済操作の成功応答を失敗へ変えない。

```sh
BACKEND_NEXT_TEST_DB_PORT=56434 BACKEND_NEXT_TEST_REDIS_PORT=57434 docker compose -p backend-next-314 -f packages/backend-next/compose.test.yml up -d --wait postgres redis
node docs/superpowers/compatibility/antenna-management/source-probe.mjs --check
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/antenna/management.test.ts test/unit/composition/http-app.test.ts
BACKEND_NEXT_TEST_DB_PORT=56434 BACKEND_NEXT_TEST_REDIS_PORT=57434 pnpm --filter backend-next test:integration test/integration/antenna-management.test.ts
node --test scripts/antenna-management-contract.test.mjs
node scripts/check-shipping.mjs --base 85aef2b879
BACKEND_NEXT_TEST_DB_PORT=56434 BACKEND_NEXT_TEST_REDIS_PORT=57434 docker compose -p backend-next-314 -f packages/backend-next/compose.test.yml down
```

[backend-nextの検証手順](../../../../packages/backend-next/README.md#検証)に従い、Compose起動にもテストと同じ公開ポートを指定する。実依存検証には専用Compose `backend-next-314` の PG56434 / Redis57434 を使用。ユーザー環境の `misskey-infra` は使用しない。

`compatibility-predecessor.json` は共有HTTP compositionとrouteテスト、`inventory-predecessor.json` は対応表4ファイルの今回の追加だけを固定hash・byte offsetで取り除き、既存証跡を当時の入力へ結ぶ。未知の差分は通過させ、古い測定を現在runtimeの成功へ昇格させない。

未完了: アンテナ notes/remove-note の閲覧操作、Move、import/export/clean、全WS、本家full server比較。AntennaService全体・親 #185/#114、投稿全体の完成は示さない。#532 は詳細ユーザー表示 #297 待ちのまま維持する。

Webレビューで確認した既知の本家動作: `create` は count → Role上限 → insert を個別に実行するため、同時作成を利用者単位で直列化しない。固定本家の `models/_.ts` 94–95行の `insertOne` は insert 後に通常 `findOneOrFail` を呼び、`update` も通常Repositoryで再読込する。このためreplica有効時の作成/更新直後の再読込・応答・internalイベントはreplica遅延の影響を受ける。今回もこの経路を維持し、primary固定や追加ロックの保証は導入しない。上記実HTTP/PG比較はreplica無効の専用DBで実行したもので、遅延replicaでのアンテナ操作自体は未実測。[既存のrouting契約](../database-options/replication.md)も参照する。
