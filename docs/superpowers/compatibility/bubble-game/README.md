# Bubble game register / ranking (#528)

固定本家: `misskey-dev/misskey@8e07cf085adf7009583d234a208e30436f020e26`。実装基点: `tiramiss-community/tiramiss@e31917bb57101596698dc79acbceee6914924c16`。親 #192 / 全体 #114 は未完了。

`src/modules/bubble-game/public.ts` が登録の認可・入力・seed判定を所有し、`src/platform/database/bubble-game.ts` が通常の TypeORM insert / find と UserLite 材料を取得する。`src/composition/bubble-game-http.ts` を通常 `createBackendHttpApp` へ登録した。新しい独自migration・不正プレイ検証・Reversi変更はない。`MiBubbleGameRecord` は固定本家から同期コマンドで追加し、既存migrationの業務schemaと履歴を維持する。

## 契約と比較境界

- register: native または `write:account`、凍結拒否、入力の前に rate を消費する。moved account は本家同様に拒否しない。score / seed / logs / gameMode / gameVersion と解釈した seededAt を保存し、isVerified=false。成功は空本文204。
- seed: `parseInt(seed, 10)` を維持し、未来と5時間を超える過去だけを拒否する。現在とちょうど5時間前は許可する。gate完了後に時計を読み、IDにも同じ時刻を使う。suffix / 空白は本家同様に解釈する。NaN / 日付範囲外、int4 overflow、gameMode の DB 長制約はDB失敗へ到達する。
- ranking: gameMode が同じで seededAt が直近7日の cutoff より厳密に後、score DESC、最大10件。user ごとの重複除去や isVerified 条件、未来の seededAt の追加除外、同点の独自順序を足さない。公開 UserLite を既存 reader から組み立てる。
- ranking の公開 GET は `public, max-age=60`。認証済み GET と POST は既存共通HTTPの private cache 方針を使う。register GET は405。
- production の Redis quota は `bubble-game/register` の30秒 minInterval、1時間120回、Role の rateLimitFactor を使う。factor=0 は既存quotaも回避する。guest の IP quota は資格欠如拒否より前に消費する。登録とランキングの DB 障害、quota の Redis MULTI 拒否は500で伝播し、成功と扱わない。

`test/fixtures/bubble-game/manifest.json` は本家5ファイルの path / SHA-256 を固定する。endpoint callback、paramDef、meta、ApiCallService.call、RateLimiterService の2メソッド、getIpHash を literal source から抽出して実行し、実 PostgreSQL repository と実 Redis に接続する。privateな実行エラー診断の呼出名だけを明示bindingへ置換し、認可判断は変更しない。

本家の認証解決・DI・Nest/Fastify 起動・UserEntityService 全体は起動しない。source gateへ actor / token scope / policy factor を明示注入し、UserLite は `{ id }` double とする。新実装側は通常の listening HTTP・実 token 認証・PG/Redis を通す。ランキングは source の record / score / user ID と照合し、別に実 reader の username / host / avatar / remote emoji / badge / onlineStatus と公開field集合を検証する。既存 UserLite reader の全機能をこの28件だけで再証明したとは扱わない。本家 full-server HTTP/PG 比較ではない。

## 再実行と結果（2026-12-03）

専用Compose project `backend-next-bubble528-test`、PostgreSQL 18 `55828` / Redis 8 `56528`。共有開発環境を使わず、テストはランダム名DBとRedis prefixを作る。Redis ACL障害注入はこの隔離インスタンスだけに行い、finallyで復旧する。

```sh
pnpm install --frozen-lockfile --filter backend-next... --offline
pnpm --filter backend-upstream sync:check
pnpm --filter backend-upstream test
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
BACKEND_NEXT_TEST_DB_PORT=55828 BACKEND_NEXT_TEST_REDIS_PORT=56528 \
  docker compose -p backend-next-bubble528-test -f packages/backend-next/compose.test.yml up -d --wait postgres redis
pnpm --filter backend-next test test/unit/bubble-game/public.test.ts test/unit/access/authorize.test.ts test/unit/http/endpoint-access.test.ts test/unit/http/api-endpoint.test.ts test/unit/public-status/public.test.ts
BACKEND_NEXT_TEST_DB_PORT=55828 BACKEND_NEXT_TEST_REDIS_PORT=56528 \
  pnpm --filter backend-next test:integration test/integration/bubble-game.test.ts
node scripts/check-shipping.mjs --base e31917bb57
```

- PASS: sync一致・同期5件、依存順build / typecheck。
- PASS: 近傍単体79件（5 files、うち bubble-game 9件）。別実行のpackage-import・既存composition・bubble-gameは32件成功（bubble-game 9件は重複）。
- PASS: source / listening HTTP / PG / Redis 28件（1 file、0 fail / 0 skip）。migration履歴検査・登録済schema差分0・user削除cascadeを含む。
- PASS: changed-file lint / SPDX / locale safety（shipping）。

最初の比較実行ではapp token fixtureを16文字にしてnative tokenと解釈させてしまった点、認証済みcache・405空本文・固定時計のRetry-After期待値に誤りがあり、fixture/assertionを修正した。2回目は28件成功。型検査のfixture JSON型とsource helperの宣言を明確にした後の最終実行も28件成功した。失敗を本家一致の成功に混ぜない。

旧backendのmeta/paramDef/res、misskey-js生成元、locale、既存migrationは変更しない。#383/#283はOPENだが、本sliceが使うGET/cache・auth/scope・Redis limiterは既存実装にあり、親全体の閉鎖を前提にしない。#192のReversi・stream・timer比較は各担当に残る。
