# Clip所属・favorite #500

固定本家 `8e07cf085adf7009583d234a208e30436f020e26`、fork基準 `c3e5797b6d`。#187 の #461 に続き、通常HTTPの `clips/add-note`・`remove-note`・`favorite`・`unfavorite` を接続する。Entity・migrationは既存同期を利用し変更しない。

所属追加・削除はclip所有者だけが操作できる。追加は所属件数と実効Roleの `noteEachClipsLimit` を先に比較するため、上限時は重複やNote不存在より上限エラーが優先する。Noteの可視性照会は本家に無く、Note外部キーの不存在と所属一意制約の重複を対応するUUIDのエラーへ変換する。所属行の成功後に `lastClippedAt` 更新と `clippedCount` +1を独立して開始し、待たずに共有updated通知へ進む。削除成功後はcount -1を開始する。lastClippedAtを削除で更新しない。通常SQL失敗で所属の保存・削除は巻き戻さず、補助更新は診断して終了時に開始済み処理を待つ。追加のtransaction・ロック・retry・厳密な同時上限保証は導入しない。

favoriteは本人の非公開clipと他者の公開clipを受け付け、再操作を `ALREADY_FAVORITED` にする。unfavoriteは既存favoriteがあれば現在非公開の他者clipからも解除でき、再操作を `NOT_FAVORITED` にする。保存・削除の通常失敗では500と既存状態を維持する。favoriteではupdated通知・所属counterの更新を行わない。両favorite操作は `write:clip-favorite`、所属操作は `write:account`。四つとも凍結・移行済みアカウントを拒否する。

追加だけは本家の1時間20件のRedis枠とRoleの `rateLimitFactor` を利用する。認証済みのquotaは凍結・移行・scope・入力の拒否より先、ゲストIP quotaはcredential拒否より先に消費する。ゲストIP枠は `enableIpRateLimit: false` で無効化する。既存rate limiter同様productionだけで有効になる。

`source-probe.mjs` は固定Git objectからliteralなClipService.addNote/removeNote、四endpointのcallback/meta/paramDefを抽出する。30ケースの所有・公開・不存在・hidden Note・重複/上限優先・favorite再操作・独立更新の失敗・通常保存失敗を観測する。Repository・Role・ID・時計・publicationは明示doubleで、detached拒否はharnessだけが観測する。本家full server/PG実行ではない。実装の単体31件はこの結果へ直接照合する。認証共通gate・quotaの順序は固定ApiCallService.ts:369–410も読解し、製品の通常HTTPで別に検証する。

実際のlistening HTTP/PostgreSQL/main Redis/別pubsub Redisで35件を実行した。30source入力を応答・保存・counter・日時・通知で比較し、追加でscope/credential/凍結/移行、割当Role、再favorite→非公開化→解除、production quotaと拒否優先、共有timer、Redis失敗を確認する。PostgreSQLの `FOR NO KEY UPDATE` でlastClippedAt更新だけを止め、所属保存済みHTTP204と、開始済み更新を待つdrainを観測した。#461の管理24件も再実行し計59件がPASS。HTTP子をSIGTERMで停止するprocess試験、全ユーザー表示、一覧/Note閲覧、WS受信をこのreceiptで検証したとは扱わない。

```sh
# Node 24.17.0、リポジトリ固定pnpm 12.9.1
pnpm --filter backend-upstream sync:check
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
node docs/superpowers/compatibility/clip-membership/source-probe.mjs --check
pnpm --filter backend-next test test/unit/clip/membership.test.ts test/unit/clip/management.test.ts test/unit/composition/http-app.test.ts test/unit/composition/http-app-work.test.ts
BACKEND_NEXT_TEST_DB_PORT=56500 BACKEND_NEXT_TEST_REDIS_PORT=57500 BACKEND_NEXT_TEST_PUBSUB_REDIS_PORT=57501 docker compose -p tira-member500 -f packages/backend-next/compose.test.yml up -d --wait postgres redis redis-pubsub
BACKEND_NEXT_TEST_DB_PORT=56500 BACKEND_NEXT_TEST_REDIS_PORT=57500 BACKEND_NEXT_TEST_PUBSUB_REDIS_PORT=57501 pnpm --filter backend-next test:integration test/integration/clip-membership.test.ts test/integration/clip-management.test.ts
node --test scripts/clip-membership-contract.test.mjs scripts/clip-management-contract.test.mjs
node scripts/backend-contract-inventory.mjs --check
node scripts/check-shipping.mjs --base c3e5797b6d
BACKEND_NEXT_TEST_DB_PORT=56500 BACKEND_NEXT_TEST_REDIS_PORT=57500 BACKEND_NEXT_TEST_PUBSUB_REDIS_PORT=57501 docker compose -p tira-member500 -f packages/backend-next/compose.test.yml down
```

最初の実依存33件がPASSした後、quota/timerを追加し35件をPASSした。quotaの外部独立レビューでgate前の課金とguest枠の不足を発見し、bad-scopeの429期待が403になる失敗を確認して修正した。管理timer試験の1失敗は別のquota試行を同時実行した際に同じhost topicへ通知が入ったためであり、同じ専用依存で並行実行しない再実行は59件PASS。source30/単体31の期待値をこの原因で変更していない。

対応表は四API・二Entity・counter責任の有限範囲を更新する。`predecessor.json` は変更した共有入力だけを固定基準へ戻すexact byte patchで、古いreceiptを書き換えず未知driftを受け入れない。#501 の一覧・所属Note閲覧、#462/#463 のWS、Note削除の再実装は範囲外。#187/#114全体や本番切替の完了を示さない。

CLIレビュー後の補正: ロック保持中に検証が失敗しても、HTTP終了待機へ入る前に内側finallyでrollbackする。注入した `injected cleanup failure` が元の例外として伝播し、hook timeoutなしで終了することを観測し、注入を除いた通常35件も再検証した。quotaと所属上限の二つのRole評価は本家ApiCallService/ClipServiceの別呼び出しを維持し、同時刻へ固定する提案は採らない。製品処理・source期待値・過去の59件のreceiptは変更しない。
