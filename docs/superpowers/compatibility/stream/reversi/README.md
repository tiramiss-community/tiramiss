# Reversi channel比較 (#475)

固定本家 `misskey-dev/misskey@8e07cf085adf7009583d234a208e30436f020e26` に対する `reversi`・`reversiGame` の追加比較。runtime snapshotは `e31917bb57101596698dc79acbceee6914924c16`、本変更は比較テストと記録だけ。#354/#471/#472/#473/#474が統合済みであることを確認した。ゲーム業務を再実装せず、通常HTTP/WebSocket compositionに接続された先行実装を同じ入力で再測定する。

## 比較する契約

| 対象 | 実行する証拠 |
| --- | --- |
| reversi本人宛invited/matched・他ユーザー分離・認証/scope/guest拒否・購読解除 | `reversi-matchmaking.test.ts` のliteral endpoint/service/packer/channel比較と通常gate試験。実際のmatch要求とRedis ZSETを通る。 |
| ready/settings/cancel・不正値/状態・双方参加者・観戦者/guest・3秒再判定 | `reversi-setup.test.ts`。開始前cache保存と開始時DB bake、ready解除/取消、切断後の実3秒開始も比較。 |
| putStone・合法/不正/手番/重複/終局・claimTimeIsUp | `reversi-play.test.ts`。DB/cache/log/CRC/勝者と期限をliteral service/channelで比較する。 |
| 対象game置換・解除後の旧購読への不配送 | `reversi-stream.test.ts`。2ゲームへ実settings/ready要求。同じ接続の新gameの正イベントで置換を確認し、disconnect後は別channel IDの正イベントをFIFO fenceとして旧IDへの不配送を確認する。 |
| 両参加者/観戦者/guestへの実logと他gameへの不配送 | `reversi-stream.test.ts`。通常WSから合法手を要求し、全受信者のpayloadと保存結果をsourceと比較。 |
| 競合する同手番の2接続 | 同じcache snapshotの2回のRedis GET後にbarrierを解放する。2操作IDのlogを発行しcacheは1手、DBは未bakeという本家の非原子的結果を比較。イベント間順序は保証せず操作IDで整列する。 |
| 切断・停止とtimer寿命 | 既存setupのsocket close/切断後開始、追加通常composition停止のsocket close/Redis subscriber解放、既存 `test/processes/reversi-play.test.ts` のSIGTERM/再起動を再実行。開始待ちはprocess内、手番期限はRedisに残る。 |

本家のliteral methodsはhash付き既存 `test/fixtures/reversi-matchmaking`・`reversi-setup` と `test/helpers/reversi-*-source.ts` を使う。Reversi engineも既存contract testで固定hashを検査する。UserLiteはid/username/name projection、DI・IdService・socket envelope・HTTP gateは明示double。本家full Nest起動との比較ではない。

購読置換/切断のsource helperはConnection全体の実行ではなく、literal game channelのinit/disposeを接続するbridgeである。固定 `Connection.ts` の `connectChannel`（既存IDをdisconnect後に置換、init後ack）、`disconnectChannel`（dispose後delete）、`onChannelMessageRequested`（IDのonMessageへ中継）、`dispose`（各channel解放）も直接読んでbridgeと照合した。ackは前のenvelopeの処理を示すだけで、非同期保存の完了は意味しない。保存とpubsubイベントは別に待つ。guest/source認証doubleを本家認証比較と呼ばず、通常product gate試験を別証拠とする。

通常停止のsubscriber解放試験はproductのみで、本家full processとの停止比較ではない。shared responsibility `responsibility:stream-channels:25` はdriveを含むためpartialを維持する。bubble game・他stream・親#189/#192/#114全体の完成や、競合直列化・exactly-once・永続開始timerの保証を追加しない。

## 実行

専用worktree `/tmp/tiramiss-stream475` と独立install、Compose `tiramiss-475` のPG55475/Redis56475を使う。integrationとprocessは同じ依存へ同時実行しない。

```sh
pnpm --filter backend-next... build
pnpm --filter backend-next typecheck
pnpm --filter backend-next test test/unit/reversi test/unit/stream
BACKEND_NEXT_TEST_DB_PORT=55475 BACKEND_NEXT_TEST_REDIS_PORT=56475 pnpm --filter backend-next test:integration test/integration/reversi-stream.test.ts test/integration/reversi-play.test.ts test/integration/reversi-setup.test.ts test/integration/reversi-matchmaking.test.ts test/integration/reversi-read.test.ts
BACKEND_NEXT_TEST_DB_PORT=55475 BACKEND_NEXT_TEST_REDIS_PORT=56475 pnpm --filter backend-next test:process test/processes/reversi-play.test.ts
pnpm --filter backend-upstream sync:check
node --test scripts/reversi-stream-contract.test.mjs scripts/reversi-play-contract.test.mjs scripts/reversi-setup-contract.test.mjs scripts/reversi-matchmaking-contract.test.mjs scripts/reversi-read-contract.test.mjs
node scripts/backend-contract-inventory.mjs --check
node scripts/check-shipping.mjs --base e31917bb57
```

最終結果・実測入力hashは `current-evidence.json`。以前のreceiptは更新せず、共有台帳の今回の厳密な差分だけ `predecessor.json` と既存projectionへ接続する。初回テスト入力のfuture ID clamp、二重close、期待payload不足と、別試験を同じtopicで同時実行したsubscriber件数の失敗は最終成功件数に含めない。

2026-12-03の最終測定: build/typecheck/shipping PASS、近傍unit **434件/16files**、実依存integration **98件/5files**（追加4件＋既存94件）、通常HTTP子process **2件/1file**。失敗0・skip0。既存の障害注入による診断ログとpgの既知の並行query警告はPASS件数と別に記録する。
