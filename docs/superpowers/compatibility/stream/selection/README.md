# 選択対象stream（#458 / #460）

固定本家 `8e07cf085adf7009583d234a208e30436f020e26` の userList・roleTimeline・antenna の literal channel と共通可視性/本文hideメソッドを実行し、75観測とlist timerの開始/更新/解除を `source-cases.json` に保存する。Nest・Repository・clock・transport・反応照会はdoubleで、本家full serverのHTTP/PG/Redis比較ではない。新実装はこの期待値を単体テストへ直接入力する。hashtagのOR of ANDは[既存の40観測](../hashtag/README.md)を再実行する。

## 契約

- `userList` は文字列listIdと所有者を確認し、既存notesStreamをmembershipで選ぶ。接続時の非待機取得と5秒ごとの取得、チャンネル投稿除外、withFiles/withRenotes、返信・可視性・mute/block、本文hide・受信者反応補完とuserListStreamの汎用イベントを維持する。本家のmembership取得はuserIdだけをselectするため保存済みwithReplies=trueも反映しない。この挙動は[UF-023](../../../../backend-next/upstream-findings/packages/backend/src/server/api/stream/channels/user-list.md)として記録し、同じprojectionで維持する。
- `roleTimeline` は匿名可・非共有で、文字列roleIdのRoleがisPublicかつisExplorableであることを接続時と全イベントの直前にDBで確認する。Role消失・非公開・非探索では配信しない。noteはpublicだけを許し、匿名の作者/reply/renoteのログイン要求を確認する。他イベントも現在Role条件を満たす場合に転送する。
- `antenna` は認証・read:account・文字列antennaId・所有者を確認する。raw producerのnote IDから現在DBを閲覧者向けに再packし、可視性・mute/block・本文hide・反応補完を適用する。消失Noteは既存readerの例外を診断して配信せず、後のイベントは継続する。アンテナ自体の所有/存在をイベントごとに再確認しない点と他イベントの転送は本家どおり。
- 各channelは既存registryとconnection publication配送に参加し、新しいRedis subscriberを作らない。disconnect・同ID置換・socket close・HTTP停止で購読とlist intervalを解放する。開始済みmembership取得は既存のtask drainへ参加し、停止中に完了しても次のpollや配信を開始しない。

匿名userListは所有者不成立としてackなしで拒否する。本家はrequireCredential=falseのままuserを逆参照して例外になるが、購読・配信が成立しない結果を維持し、例外そのものは再現しない。timerの失敗は既存loggerへ診断し開始済み処理を停止時に待つ。共有Redis subscriber・frame上限・clone・following鮮度の既存差異は[親資料](../README.md)に従う。

## 再実行と実測範囲

```sh
UPSTREAM_ROOT=/path/to/pinned-checkout node docs/superpowers/compatibility/stream/selection/upstream-probe.mjs
pnpm --filter backend-next test test/unit/stream
BACKEND_NEXT_TEST_DB_PORT=55458 BACKEND_NEXT_TEST_REDIS_PORT=56458 \
  docker compose -p tiramiss-selection458 -f packages/backend-next/compose.test.yml up -d --wait postgres redis
BACKEND_NEXT_TEST_DB_PORT=55458 BACKEND_NEXT_TEST_REDIS_PORT=56458 \
  pnpm --filter backend-next test:integration test/integration/selection-websocket.test.ts test/integration/selection-lifecycle.test.ts test/integration/hashtag-websocket.test.ts test/integration/streaming-lifecycle.test.ts
```

2026-11-30、base `b084056d085e`、Node26.13.1/pnpm12.9.1、専用Compose `tiramiss-selection458` のPG55458/Redis56458で測定した。実通常HTTP投稿→既存producer→Redis→list/Role/antennaの実WebSocket購読を通し、所有者・匿名・実MiApp token、5秒でのmember削除/再追加、保存済みwithRepliesのprojection、Roleの二つの公開条件と消失、antennaの現在DB再pack・消失Note後の継続を確認する。別の実WS/Redis＋明示clock試験で4999/5000ms、同ID置換・切断・socket close・停止後のinterval解放と開始済みreadのdrainを確認する。

結果: stream単体393件、実依存20件（selection5件・hashtag1件・既存lifecycle14件）、build/typecheck・upstream sync・shippingが成功した。実測結果はPRの検証欄と合わせて確認する。PostgreSQLの既存query並列実行deprecationと、意図的な消失Noteの診断は正常系の成功と区別する。

管理APIの再実装、list/Role/antennaの閲覧一覧API、他channel、#185/#189全体、投稿全体#176・切替#139の完了は含めない。
