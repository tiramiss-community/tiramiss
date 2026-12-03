# お知らせ管理一覧 (#451 の限定 slice)

固定本家 `8e07cf085adf7009583d234a208e30436f020e26`、着手元 develop `599afd50bfbf6223a272e07f1fbab8c20463f810`。通常の HTTP composition に `POST /api/admin/announcements/list` を追加する。#451 の create/update/delete・監査・作成通知・予約変更は未実装のまま残し、親 #194/#114 を完了とはしない。

全体一覧は `userId` の省略/nullで global のみ、指定時は当該利用者向けのみを返す。既定 `status:active` は保存済み isActive と期限を両方確認し、期限ちょうどから archived に含める。`status:all` は両方を含むが、出力 isActive は同じ時刻境界で計算する。既読人数は閲覧者に限定せず全利用者を数え、forExistingUsers・silence 等も管理者向けの保存フィールドとして返す。read query や描画の失敗を個別項目の省略へ変更しない。

認証、保存済みロールによる moderator/root/administrator 資格、凍結と委譲トークンの `read:admin:announcements` を入力検証より先に確認する。GET は405、成功・失敗とも共通 private cache を維持する。ID優先、排他的範囲、sinceだけの昇順、その他の降順、日付0を未指定として扱う既存 pagination 契約を使う。日付から生成するIDの末尾は本家同様に生成器に依存するため、実DBの日付比較は保存行と異なるミリ秒を使う。同一ミリ秒でランダム末尾まで一致する保証を追加しない。

## 比較と限界

`test/fixtures/announcement-admin-list/manifest.json` の2 snapshotは固定Git blobと同一であることを確認した。helper は SHA256 を検査し、literal endpoint callback/paramDef/metadata と QueryService.makePaginationQuery を抽出実行する。両実装へ同じ実 PostgreSQL repository を渡し、本家の時刻・ID生成/解析は明示入力にする。本家 Nest/Fastify 全体を起動した測定ではない。新実装は通常 composition、listening HTTP、実トークン/Role/PG/Redisを使う。認証 gate は既存の共通契約を利用し、Role cache鮮度の同等性を今回新規に証明しない。

global/個人宛の active/archived/all、期限境界、保存属性・既読2人、ID/日付11種の選択・ページング、空結果、権限7種とscope/無認証/入力不正/GET/cacheを比較した。announcement と announcement_read を別々に rename する障害注入で、本家callbackの失敗、新HTTPの500、private cache、復旧・保存行の不変を確認する。管理一覧はqueue投入・監査・通知の契約を持たず、それらの移植を主張しない。

## 再実行と実測

2026-12-03、Node26.13.1 / pnpm12.9.1、専用 Compose `tira-public451` の PostgreSQL18:55531 / Redis8:56531、ランダムDBとRedisprefixを使用。

```sh
pnpm install --frozen-lockfile --filter backend-next...
pnpm --filter backend-upstream --filter misskey-reversi build
pnpm --filter backend-next build
pnpm --filter backend-next typecheck
pnpm --filter backend-next test test/unit/announcement-admin-list.test.ts test/unit/announcements.test.ts test/unit/shared/pagination.test.ts test/unit/composition/http-app.test.ts
BACKEND_NEXT_TEST_DB_PORT=55531 BACKEND_NEXT_TEST_REDIS_PORT=56531 docker compose -p tira-public451 -f packages/backend-next/compose.test.yml up -d --wait postgres redis
BACKEND_NEXT_TEST_DB_PORT=55531 BACKEND_NEXT_TEST_REDIS_PORT=56531 pnpm --filter backend-next test:integration test/integration/announcement-admin-list.test.ts test/integration/announcements.test.ts
node scripts/backend-contract-inventory.mjs --check
node scripts/check-shipping.mjs --base 599afd50bf
BACKEND_NEXT_TEST_DB_PORT=55531 BACKEND_NEXT_TEST_REDIS_PORT=56531 docker compose -p tira-public451 -f packages/backend-next/compose.test.yml down
```

PASS: 近傍unit62件、listening HTTP/PG61件（新一覧27+既存お知らせ34）、build/typecheck、lint/SPDX/locale safety。初回のmain checkout依存共有では古いupstream buildとRE2 ABI不一致により検証を開始できず、分離したoffline install/buildで解消した。初回のdate比較では両生成器の同一ミリ秒末尾の差が現れ、上記の分離した日付入力へ修正した。初回lintの空行違反とroute一覧期待値も修正済み。これらをPASS件数へ含めない。

過去の比較receiptは更新せず、変更した共有入力だけを finite predecessor に記録する。#529 の公開3APIはPR #659の成果を継承し、MIME保存・配信consumer #284/#321待ちを維持する。#530のpromo/readはPR #639済み、pinned-usersは#297待ち、#494は#483の候補filter待ちのため、このsliceでは変更していない。

CHANGELOG候補: backend-nextに管理者向けお知らせ一覧APIを追加。
