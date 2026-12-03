# Reversi matchmaking (#471)

固定本家 `8e07cf085adf7009583d234a208e30436f020e26` の `reversi/match`・`cancel-match`・`invitations` と `reversi` channel を通常 HTTP / WebSocket の組み立てへ接続する。親 #192、全体 #114。先行 #354 の registry と #473 のゲーム定義・詳細描画を利用する。対局の設定・開始・着手・終了は #472 / #474、ゲーム操作 channel の比較は #475 に残る。

招待は受信者別 ZSET に保存し20秒以内の score を読む。保存先キーは120秒TTL、ランダム待機キーは15秒TTLで、いずれも `EXPIRE NX` によって既存TTLを延長しない。ランダム待機は新しい3項目から本人のprefixを除いて先頭を選ぶ。招待を優先し、その場合は irregular option を引き継がない。待機者との成立では双方の option を OR し、両者の通常形・option付き形を除去する。

3分以内の未開始対局は、特定相手なら両方向、ランダムなら本人を含む最新IDを再利用する。`multiple` はこの検索だけを迂回する。新規成立では本家既定の盤面・未開始状態を保存し、参加者relationを含む行を直後に1時間TTLでキャッシュする。`matched` は待っていた側、`invited` は招待された側へだけ配送する。取消は本人の待機項目、または特定相手宛ての本人の招待だけを消す。

一覧は削除済ユーザーを省略し、`UserEntityService.packMany` と同じDB取得順を保持する。UserLiteは既存の材料readerと純粋表示を再利用し、受信者を明示して非公開ロールbadgeの表示判断も引き継ぐ。

## 比較と検証

`test/fixtures/reversi-matchmaking/manifest.json` は固定本家から複製した6ファイルのSHA-256を保持する。`test/helpers/reversi-matchmaking-source.ts` はそれを検査し、endpointのschema/callback、ReversiServiceの対象methodとgame packer、channelのinit/disposeをそのまま評価する。本家methodを実 PostgreSQL / Redis、listening HTTP / WebSocket の狭いハーネスで実行し、新実装の通常 `createBackendHttpApp` / `openPostingWebSocket` と同じ入力・DB/Redis状態・WS payloadを比較する。

本家のNest全体起動・共通API認証gate・完全なConnection protocolを再現するものではない。`Repository.insertOne` の insert+relation読取、Getterの存在確認、UserLiteのidentityとpackManyのDB選択、IdService、標準盤面、HTTP/WS bridgeを明示doubleとする。一般の認証・scope・凍結・guest channel拒否は新実装の既存gateを実トークンと実WSで追加確認する。UserLiteの全フィールドや本家cacheの鮮度全体をこのsliceの独立比較とはしない。

13シナリオをsource/productで対照する: 特定招待の承諾、ランダム成立とoption、受信招待優先、既存対局とmultiple、期限切れと20秒境界、特定取消、ランダム取消、成立後の取消、不正相手、新しい待機者優先、TTL非延長、削除済/複数招待者。各シナリオは応答・全対局行・キャッシュの参加者snapshot/既定盤面/TTL・ZSET内容/score・受信者ごとの実WSイベントを比較する。

さらに取消をRedis選択の後に割り込ませ、取消成功後でも選択済み対局が成立する本家の非原子的境界を両実装で確認する。通常入口の匿名/不正token、read/write scope、凍結、ユーザー別配送、guest拒否、disconnectとsocket close後の解除・再接続を確認する。取消による受理済リクエストの取り消しや、並行要求の一意成立を新たに保証しない。

```sh
pnpm --filter backend-upstream sync:check
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/reversi/matchmaking.test.ts test/unit/reversi/read.test.ts test/unit/composition/http-app.test.ts test/unit/stream/receiver.test.ts
BACKEND_NEXT_TEST_DB_PORT=57471 BACKEND_NEXT_TEST_REDIS_PORT=58471 pnpm --filter backend-next test:integration test/integration/reversi-matchmaking.test.ts test/integration/reversi-read.test.ts
node --test scripts/reversi-read-contract.test.mjs
node scripts/check-shipping.mjs --base 97dcecd005
```

専用Compose project `tira-471`、PG57471 / Redis58471を使用し、既存開発DBや他担当の環境は利用しない。新21件と既存read43件、近傍単体44件、build/typecheckとshippingがPASS。初回のfixture token長・Profile不足・UserLite比較projection・access token長の失敗は、成功件数に含めない。

## 差異と残範囲

本家の非待機cache書込・stream発行は、開始した仕事を診断しHTTP終了時に待つ。診断自体の例外も未処理拒否へ変えない。DBとRedis/Pubsubのatomic commit、Redis消失からの復旧、並行承諾の唯一性や取消の強い保証は追加しない。操作中のゲーム、開始待ちtimerや手番期限、清掃接続は後続の所有範囲を維持する。#192 / #114全体や本番切替の完成を意味しない。

`predecessor.json` と `scripts/compatibility-inputs/reversi-matchmaking.json` は変更した共有入力の正確な追加差分だけを履歴へ投影する。過去のread測定を新しい測定へ付け替えず、今回のread回帰43件は別の実測として扱う。


## Webレビュー後の比較補強

保存行ごとのIDを `game-1` / `game-2` へ写し、DB・HTTP・cache・matchedイベントの参照関係を保って比較する。保存行にないIDは置換せず、複数対局の取り違えも検出する。複数招待の応答順は各系で実際に選択したDB行順と照合し、その後の系間比較だけをID順へ揃える。通常WSのactivity更新によってDBの物理順が変わっても、無ORDERの選択へ新しい順序保証を加えない。

source harness の非待機失敗は拒否handlerで保持し、完了後の `idle()` でも一度観測する。修正前に失敗の見落としと未処理rejection、全IDを一つへ置換する検査の欠落を再現し、修正後の全integration64件（新21 + read43、失敗/skip 0）で再測定した。最初の60件のreceiptは `history/r1-current-evidence.json` にbyte単位で残す。

実Redisの専用ACLでZADDだけを拒否すると、特定招待・ランダム待機とも固定本家/新実装は204・未保存になる。`pipeline.exec()` がコマンド別の拒否を結果配列へ返す本家の境界を引き継ぐ。接続をRedis側の `CLIENT KILL` で切断してから要求すると、両系とも読取失敗で500・未保存になる。[UF-029](../../../backend-next/upstream-findings/packages/backend/src/core/ReversiService.md) に制約を記録した。Webレビューの提案で、このエラー境界をHTTP失敗へ変更する追加契約は採用しない。
