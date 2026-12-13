# 管理者によるメール送信 #545

対象は [#545](https://github.com/tiramiss-community/tiramiss/issues/545) の `/api/admin/send-email`。親は #194、全体は #114。#334 のメール送信サービスと共通 API ゲートを通常 HTTP から利用する。

| 境界 | 固定本家との比較結果 |
| --- | --- |
| 認証・認可 | 匿名・無効トークンは 401。凍結、モデレーター権限、`write:admin:send-email` scope を入力検証より先に判定する。root、管理者、モデレーターの native token と、scope のあるモデレーターの委任トークンは送信できる。旧アプリのトークンはアプリの権限で判定する。 |
| 入力 | `to`、`subject`、`text` の 3 個の文字列が必須。欠落と型不正は `INVALID_PARAM`。GET は 405。メール無効時には任意の文字列を受け付け、SMTP に接続せず 204 を返す。 |
| 配送 | 同じ `text` を plain text と HTML の素材に使う。宛先と件名、plain text、サニタイズ・CSS インライン化後の HTML の SHA-256 を SMTP で照合した。送信完了後に 204 を返す。 |
| 障害 | SMTP 宛先拒否は 1 回の接続と 1 回の宛先指定で終わり、メール本文を送らず 500 を返す。エラーの診断メッセージと種別も一致し、診断 UUID は形式を検査して正規化する。 |

[ケース入力](corpus.json) と [本家観測](observations.json) は固定本家 `8e07cf085adf7009583d234a208e30436f020e26` の比較。固定 `ApiServerService`、`ApiCallService`、`AuthenticateService`、endpoint と `EmailService` を Fastify の実リスナーで実行し、Nest の組み立て、認証用リポジトリとキャッシュ、ロール取得、ログと telemetry を fixture に差し替えた。backend-next 側は通常の HTTP と本物の PostgreSQL・Redis を使う。SMTP は両方で同じループバックの fake を使い、メッセージの時刻、MIME boundary、Message-ID は比較項目から外す。固定本家の DB・Redis・キャッシュ実装の運用と、本番 SMTP は未測定。既存ゲートの本文トークン型違反の扱いは共通 API の承認済み差異に従う。[共通 API の比較](../api-common/README.md)

## 再実行

リポジトリルートで実行する。Node v26.4.0、pnpm v12.9.1、専用 Compose `backend-next-b757-545`（PostgreSQL 55545、Redis 56545）で測定した。固定 Git object と OpenSSL が必要。

```sh
export BACKEND_NEXT_TEST_DB_PORT=55545 BACKEND_NEXT_TEST_REDIS_PORT=56545
docker compose -p backend-next-b757-545 -f packages/backend-next/compose.test.yml up -d --wait postgres redis
pnpm --filter backend-upstream sync:check
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
node docs/superpowers/compatibility/admin-send-email/source-probe.mjs
pnpm --filter backend-next test:integration test/integration/admin-send-email.test.ts test/integration/account-email.test.ts
pnpm --filter backend-next test test/unit/composition/http-app.test.ts
node --test scripts/admin-send-email-contract.test.mjs scripts/account-email-contract.test.mjs scripts/backend-contract-inventory.test.mjs
node scripts/backend-contract-inventory.mjs --check
node scripts/check-shipping.mjs --base b0fa2517af
docker compose -p backend-next-b757-545 -f packages/backend-next/compose.test.yml down
```
