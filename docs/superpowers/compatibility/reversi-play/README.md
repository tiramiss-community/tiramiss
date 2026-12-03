# Reversi play/end (#474)

固定本家 `8e07cf085adf7009583d234a208e30436f020e26` の `putStoneToGame`・`checkTimeout`・`surrender`・`endGame` と投了 endpoint を、通常 WebSocket / HTTP compositionへ接続した。実装snapshotは `6d92eeebe9`。#471/#472/#473のマッチング・設定開始・参照を引き継ぐ。追加のchannel横断比較 #475、定期清掃起動 #514、bubble gameと親 #192/#114の全体完成は含めない。

合法手は共有の `misskey-reversi` engineで判定し、復元した手番・参加者・配置可否を確認する。ログは時刻差分の配列、CRCは十進文字列でcacheへ保存し、`log`へclient操作IDを返す。同じ手の再要求を操作IDで重複排除せず、その時点の盤面と手番で判断する。次の手番のRedis期限だけを更新し、以前の色のkeyは削除しない。通常着手はDBへbakeせず、終局・投了・timeoutでログと勝者、理由別の敗者、終了日時を本家の列へ確定する。`log`は終局のDB更新前、`ended`はDB更新・pack後に発行する。更新対象のDB行が消えた場合、cache上の着手とlogは残り、endedは捏造しない。

投了HTTPはnative/tokenの既存gateと `write:account` を使う。入力のあとに欠落→終局済み→参加者の順でpublic errorを返す。その後に本家serviceと同様に再読込し、途中で終了していたら静かに戻り、途中で行が消えたらplain internal errorになる。未開始でも投了できる。timeoutは開始済み判定や参加者制限を追加せず、サインイン済みの観戦者も `claimTimeIsUp` を呼べる。guest commandは無視される。engineの現在手番の期限が切れたときだけ敗者を決める。自動終局schedulerは追加しない。

cacheは既存1時間TTLを引き継ぎ、各書込で更新する。cacheが期限切れ/欠落になると最後のDB snapshotへ戻り、未bakeの着手は復旧しない。終了後の要求は再保存・再発行を行わず、投了APIだけ既存の `ALREADY_ENDED` を返す。Redis/DB/pubsubの原子性、操作IDによるexactly-once、同時操作の直列化を追加の保証にしない。

## 実行と比較範囲

専用Compose `tiramiss-474`、PG55474 / Redis56474、独立install/worktreeを使用。2026-12-03に以下を実行した。

```sh
pnpm --filter backend-next... build
pnpm --filter backend-next typecheck
pnpm --filter backend-next test test/unit/reversi/
BACKEND_NEXT_TEST_DB_PORT=55474 BACKEND_NEXT_TEST_REDIS_PORT=56474 pnpm --filter backend-next test:integration test/integration/reversi-play.test.ts test/integration/reversi-setup.test.ts test/integration/reversi-read.test.ts test/integration/reversi-matchmaking.test.ts
BACKEND_NEXT_TEST_DB_PORT=55474 BACKEND_NEXT_TEST_REDIS_PORT=56474 pnpm --filter backend-next test:process test/processes/reversi-play.test.ts
pnpm --filter backend-upstream sync:check
node scripts/check-shipping.mjs --base 09b3872d9e
```

build/typecheck/sync/shipping PASS。近傍unit **40件/4files**、実依存integration **94件/4files**（新play **14件**、既存setup16/read43/matchmaking21）、通常HTTP子のprocess **2件**がPASS、失敗0/skip0。初回のfixture側オプション不足・HTTP error envelopeのkind欠落・既存timer spyがundiciの3000ms timerまで捕捉した失敗は成功に含めない。最後のコメント整形は動作を変えず、shippingはその後に再実行した。

source helperは既存hash付きservice/channel/packerからliteral methodをAST抽出し、投了callbackも固定本家の全文fixtureから抽出する。共有engineの固定本家hashは既存setup contract testで検査する。同じDB初期値・固定時刻・実Redis/WS/HTTPへ入力し、DB/cache/log/CRC/勝者/event全体を比較する。両参加者・黒割当・Llotheo、合法/不正/重複、cache有無と期限切れ、TTL、終局再要求、観戦者/guest、投了error順、DB終局保存失敗を含む。UserLiteはid/name/username projection。DI、UserLite pack、IdService、socket envelope、共通HTTP gate/error envelopeは明示doubleで、本家full Nest起動や全UserLiteの比較ではない。productの共通認証gateは既存の実装を通る。

process試験は通常ビルドのHTTP子を起動し、実WS着手後にSIGTERM/終了0、Redisのログと期限保持、停止中の期限切れ→再起動後claim→DB終局を観測する。別ケースで双方ready直後にSIGTERMし、再起動後3.2秒待っても開始しないことを確認する。開始待ちはプロセス内timer、手番期限はRedis keyという本家sourceの区別を通常プロセスで確かめる。本家full childとの直接停止比較ではない。既存#472の実3秒開始・disconnect後の継続比較と区別する。本家の空disposeを模倣せず既存shutdown契約へつなぎ、future startを解除し受理済commandと非待機cache/publicationをdrainする。永続timer/強い停止復旧は追加しない。

`current-evidence.json`は今回の測定入力を固定する。`predecessor.json`とdescriptorは共有入力の厳密な差分だけを歴史的hashへ投影し、過去の測定receiptは更新しない。追加channel比較・清掃定期起動と全ゲーム領域の残責任を維持する。

## CI route inventory correction

最新CIの広域unitは6452成功・1失敗・1skipで、既存のHTTP compositionの全route期待値に新規 `reversi/surrender` が欠けていた。ローカルでも同じ1失敗/20成功を再現し、期待routeとguest資格拒否の検査だけを追加した。修正後はcomposition **21件**＋Reversi **40件**が成功。runtimeと固定sourceは変更せず、既存の94 integration/2 process測定を保持する。R2 receiptをhistoryへ保存し、追加のroute-test hashとbaseline09からの厳密projectionを接続した。
