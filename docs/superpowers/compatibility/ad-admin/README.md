# 広告管理 (#540)

固定本家は `8e07cf085adf7009583d234a208e30436f020e26`、着手元は develop `f16fbff2f03f15d7d142b5fe4899083f5f460254`。通常の HTTP app に `admin/ad/create`・`update`・`delete`・`list` を接続した。公開 meta の広告選択は対象外であり、親 #194/#193/#114 を完了とはしない。

全 API は認証・モデレータ以上の資格と、一覧の `read:admin:ad` または変更の `write:admin:ad` を要求する。root/admin/moderator・通常ユーザー・期限切れロール・凍結・無効トークンと委譲 scope を実際の DB 材料で検証する。ロールの取得は既存共通契約へ従い、本家 RoleService の cache 鮮度まで同一とは主張しない。

期限・開始時刻は Date に変換し、応答は ISO 文字列を返す。配置・優先度・曜日・比率の追加制限は足さず、`isSensitive` 省略時は本家 Entity の false 既定値を使う。更新では省略属性を保持する。本家と同じく時刻 0 は更新されず、ID のみ・時刻 0 のみの更新は TypeORM の空 SET エラーで HTTP 500 となる。不在 ID は update/delete ごとの `NO_SUCH_AD` と UUID を保持する。作成は本家 `miRepository.insertOne` と同じ insert→別 find の順であり、その間の並行変更を原子的に防ぐ保証を追加していない。

一覧は #305 の共通 pagination plan を利用し、ID 優先・日付カーソル・排他的範囲・昇降順・上限・publishing null/true/false を維持する。非掲載一覧は本家の `AND expiresAt <= now OR startsAt > now` をそのまま再現し、未来開始の行がカーソル範囲外でも含まれる。[本家の気になる点 UF-020/021](../../../backend-next/upstream-findings/README.md)へ記録する。

保存成功後、create/delete は全保存行、update は before/after を既存 moderation_log appender に渡す。監査は本家と同じ非待機で、DB 障害を診断し、保存済みの成功応答を変更しない。開始済みの監査は HTTP 終了時に待つ。診断 logger 自体の失敗も成功応答と終了待機を壊さない。永続 retry や監査と更新の原子的確定を追加しない。MiAd は固定本家から機械同期し、新規 migration はない。

## 比較方法と限界

`test/helpers/ad-source.ts` は `test/fixtures/ad-admin/manifest.json` の SHA256 を検査し、本家の4 endpoint callback と paramDef、`QueryService.makePaginationQuery`、`miRepository.insertOne`、ApiCallService の認証～scope 判定ブロックを TypeScript から実行する。Entity と repository は専用 PostgreSQL の実物、時刻・ID は明示的な値、認可側 RoleService は明示した資格 facts に結び付ける。新実装の HTTP は実際に listen し、実トークンと DB 保存済みロール、実 moderation_log 行を使う。本家 Nest/Fastify server 全体を起動した比較ではない。

実 DB 上で CRUD の応答・3 種監査 payload・保存既定値・ゼロ/負数/false の更新、余分な入力属性の排除、不在 ID、不正入力、権限/scope を確認した。14 通りの一覧入力を literal QueryService と比較し、掲載境界は明示時刻で検証する。DB 障害は create/update の CHECK 制約、delete の trigger、一覧表の一時 rename、監査表の CHECK 制約で注入し、行の保持・成功ログの不在・復旧・監査失敗時の保存成功を検証した。

本家と新実装は同一データベースを順に使う有限比較で、競合全組合せ・本家 full HTTP・応答の内部診断文字列・全 API の互換性を証明しない。Redis は通常 runtime の実依存として起動し、広告管理固有の通知・cache 保証は追加していない。

## 実測と再実行

2026-11-29、Node 26.13.1 / pnpm 12.9.1、専用 Compose `tira-540-test` の PostgreSQL 18 (55440)・Redis 8 (56387、別 pubsub56388)、乱数名のテスト DB を使用。

- PASS: 最終単体50（広告7 + 既存 pagination24 + 共通composition19）。正確なroute一覧と4 API の未認証拒否も確認した。初期の31件はその部分集合の別実行。
- PASS: 最終の広告 HTTP/PG26。直前版の広告25 + migration/schema6 + 既存 HTTP2 の33は別実行として保持する。
- PASS: `backend-upstream sync:check`・同期テスト5・依存順 build/typecheck・変更ファイル lint/SPDX/locale safety。
- 初回の実 DB 起動前失敗はローカル install での RE2 native artifact 未生成と Node24/26 ABI 不一致だった。対応する Node26 artifact をローカル依存へ配置後、実 DB 検証に成功した。初期 unit の権限エラー期待名修正と lint 空行修正も済み。失敗した実行を成功件数に含めない。

```sh
pnpm install --frozen-lockfile --filter backend-next...
BACKEND_NEXT_TEST_DB_PORT=55440 BACKEND_NEXT_TEST_REDIS_PORT=56387 BACKEND_NEXT_TEST_PUBSUB_REDIS_PORT=56388 docker compose -p tira-540-test -f packages/backend-next/compose.test.yml up -d --wait postgres redis redis-pubsub
pnpm --filter backend-upstream sync:check
pnpm --filter backend-upstream test
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/ad/admin.test.ts test/unit/shared/pagination.test.ts test/unit/composition/http-app.test.ts
BACKEND_NEXT_TEST_DB_PORT=55440 BACKEND_NEXT_TEST_REDIS_PORT=56387 pnpm --filter backend-next test:integration test/integration/ad-admin.test.ts test/integration/migrations.test.ts test/integration/http-app.test.ts
node scripts/check-shipping.mjs --base f16fbff2f0
BACKEND_NEXT_TEST_DB_PORT=55440 BACKEND_NEXT_TEST_REDIS_PORT=56387 BACKEND_NEXT_TEST_PUBSUB_REDIS_PORT=56388 docker compose -p tira-540-test -f packages/backend-next/compose.test.yml down
```

CHANGELOG は編集していない。候補: 「backend-next: 広告管理 API と監査ログを追加」。次の管理 slice は親 #194 の残作業（例: #451）を依存ごとに確認する。今回の成果は #540 に限定し、公開広告選択・親領域の残作業を閉じない。
