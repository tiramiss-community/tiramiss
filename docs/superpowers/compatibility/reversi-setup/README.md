# Reversi setup (#472)

固定本家 `8e07cf085adf7009583d234a208e30436f020e26` の Reversi 設定・ready・開始前取消と `reversiGame` channel を通常 `openPostingWebSocket` に接続する。先行 #471 / #354 / #432 のマッチング・registry・channel/ch配送を利用する。着手・投了・手番期限の判定は #474、追加のゲームchannel比較は #475、清掃の定期起動は #514（親 #199）に残す。親 #192 / #114 全体の完成ではない。

開始前の設定と ready は1時間TTLの Redis cacheだけを更新し、双方が ready になるたびに3秒後の判定を予約する。callbackはゲームを再取得し、開始/終了済み・ready解除・取消による欠落を確認する。開始時に本家のbake対象フィールドをDBへ保存し、共有 `misskey-reversi` engineから初期CRCを計算する。backend-nextのproduction時のTypeScriptコンパイルでも型を参照するため、同packageのproduction buildでも型定義を生成する。通常盤面は最初の手番timerと `started`、開始直後に終局する盤面は `ended` のみを発行する。設定の変更を止めるのは操作した本人のreadyであり、相手のreadyではない。`noIrregularRules` による追加制限は本家同様に加えない。

channelは公開・非共有で、文字列の不正gameIdも購読できる。guestと観戦者は配信を受け取り、参加者だけが設定・ready・取消を変更できる。取消はDB行とcacheを消す。disconnect/socket closeはその購読を外し、ゲーム自体や開始timerは取消さない。HTTPプロセス終了では将来の開始timerを解除し、開始済みの操作と副作用を待ってから共有接続を解放する。本家の空disposeに強い復旧保証を読み込まず、プロセス終了後にtimerを復元しない。

`createReversiSetupStore.cleanOutdatedGames(now)` は本家と同じ「10分前の生成IDより厳密に小さい、未開始」のDB行だけを削除する。開始済み行・境界ID・cacheは維持する。新しい定期schedulerは本sliceに追加しない。

## 比較範囲と実測

`test/fixtures/reversi-setup/manifest.json` はchannelと既存の固定service/packer fixtureのSHA-256、共有engineの本家SHA-256を記録する。helperはliteral methodをASTから取り出して評価する。実PostgreSQL/Redis/WebSocketの狭いsource harnessと、製品の通常HTTP/WS compositionへ同じ入力を送り、DB行・cache・turn timer・WS payloadを対照する。本家Nest全体の起動や共通Connection bootstrapの比較ではない。

明示doubleはDI、UserLiteのidentity、IdService、WS envelope、制御可能なtimer。UserLiteの比較projectionはid/username/nameだけで、全UserLiteフィールドの独立比較を主張しない。sourceとproductの保存IDは共通の固定生成時刻とsuffixを使い、未知IDを正規化で隠さない。清掃の境界判定では双方のIdService生成値を同じ境界IDへ固定する。日時はDateだけを固定し、pollingには実時計を使う。

比較シナリオは参加者両側・観戦者・guestの設定/ready/取消権限、DBを変えない開始前cache保存、本人ready後の設定拒否、双方readyの遅延開始と初期CRC、開始済み操作拒否、開始時DB行欠落の失敗、直前ready解除/取消、黒勝ち/白勝ち/引分の初期終局、不正IDの購読とready command失敗・不正設定と購読解除、清掃の厳密境界、実際の3秒待機と参加者切断後の開始を含む。通常productだけで終了時のtimer解除・受理済失敗のdrainと診断自体の失敗を確認する。unitは全設定keyの値検証と繰返しtimerの再判定を追加する。

専用Compose project `backend-next-472`、PG57472 / Redis58472を使用した。新16件＋既存matchmaking21件＋read43件のintegration **80件**、近傍unit **429件**。初回harnessの未注入定数、ランダムID・UserLite projection、Dateを進めるpolling、必須bw不足の失敗はPASSに数えない。

```sh
pnpm --filter backend-upstream sync:check
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
NODE_ENV=production pnpm --filter backend-next... build
pnpm --filter backend-next... lint
pnpm --filter backend-next test test/unit/reversi test/unit/stream
BACKEND_NEXT_TEST_DB_PORT=57472 BACKEND_NEXT_TEST_REDIS_PORT=58472 pnpm --filter backend-next test:integration test/integration/reversi-setup.test.ts test/integration/reversi-matchmaking.test.ts test/integration/reversi-read.test.ts
node --test scripts/reversi-setup-contract.test.mjs scripts/reversi-matchmaking-contract.test.mjs scripts/reversi-read-contract.test.mjs scripts/selection-stream-contract.test.mjs
node scripts/check-shipping.mjs --base bf8bf47206
```

`predecessor.json` は今回変更した共有入力だけの厳密な差分を履歴へ投影する。過去のreceiptの測定件数・入力hashを更新せず、今回の既存テスト再測定を別結果として残す。DB/Redis/pubsubの原子的更新、同時ready/取消の唯一性、cache全損からの復旧は保証しない。非待機cacheと発行の失敗は診断し、受理済み処理を終了時に待つ。開始時のDB更新が0行なら失敗とし、stale cacheからstarted/endedを合成しない。

定期清掃・着手・投了・timeoutと全ゲーム互換性は未完了である。
