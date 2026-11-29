# 接続 command・broadcast・lifecycle（#432）

基準は develop `f16fbff2f0`、固定本家 `8e07cf085adf7009583d234a208e30436f020e26`。
9 command の受信、購読上限・参照数、broadcast と通常接続の寿命を照合する。
各 channel の業務、readNotification、接続中 token の即時失効は対象外。

## 差分と契約

残差は `broadcast` の転送欠落だった。Redis の `{ channel: "broadcast", message: { type, body } }` を、固定本家の `Connection.listen` → `onBroadcastMessage` → `sendMessageToWs` と同じ `{ type, body }` で全接続へ送る。channel ID・購読・note の可視性・guest UGC 設定による gate はない。切断・停止後の送信抑止は既存 adapter が所有する。

| 対象 | 照合・検証 |
| --- | --- |
| subNote / s / sr、unsubNote / un | 参照数3→2→1→0と最終解除後の非配送。1536件、既存noteへの再購読でLRU更新、新規追加で最古を除外、参照数のあるnoteを一回解除しても配送する |
| connect / disconnect | 不正body/id/channel/params/pong、同ID置換、共有channel重複、guest/token資格、init拒否、32件上限、上限時の同ID置換と切断後の空き |
| channel / ch | 同じID/type/bodyのdispatch、null bodyの許可、body欠落・type不正・切断済IDの無視。channel本体はecho doubleであり業務の比較ではない |
| broadcast | 認証済み・未購読guest（UGC noneを含む）への直接envelope。実Redis/WSと通常HTTP子でも確認 |
| 直列処理 | 既存実Redis/WS回帰で、pending localTimeline initに続くdisconnect/同ID置換がinit完了後に処理され、古いTLから配送しない |
| 接続資格と状態変化 | upgrade時の認証・read:account・suspended確認。接続後は同じuser/token資格を使い、関係factsは接続初回と10秒ごとに取得。channel固有のpolicyはchannel初期化の既存契約が所有する |
| timer・開始済読取 | 初回/5分activity、10秒facts、1分ping・最後のpongからstrictに2分超で切断。停止時のpending upgrade認証・render・facts refresh待機、切断後のtimer/subscriber解放を実Redis/WSで確認 |

固定本家の再評価時点は `StreamingApiServerService.attach` のupgrade認証と、`Connection.init/fetch` の関係更新を参照する。`fetch` はUser/tokenを再認証せず、profile/following/channel follow/mute/block/renote muteを更新する。新実装の実接続試験は認証結果の供給元を変更しても再認証が起きず、新規home購読が接続時permissionを使い、following変更だけが10秒後のnote配送へ反映されることを観測する。実DB上のtoken取消操作を実行した試験ではない。

## 固定本家の再現

```sh
UPSTREAM_ROOT=/path/to/pinned-checkout \
  OBSERVATION_KIND=commands \
  OUTPUT_FILE=docs/superpowers/compatibility/stream/command-cases.json \
  node docs/superpowers/compatibility/stream/upstream-probe.mjs
pnpm --filter backend-next test test/unit/stream/commands-source.test.ts
```

`command-cases.json` は14個の固定本家実行trace。probeは固定Git blobのConnection classとbindThisを実行し、受信処理・note listener・broadcast listener・wire JSONを観測する。DI生成先channelのinit/message/disposeは狭いdoubleであり、dispatchの観測にはechoを使う。metadataは固定本家のmain/home/queueStats定義を使い、新実装の比較側も同じmetadataのecho定義を渡す。期待値は新実装から作らない。

通常のprobe全体も実行するためmanifestには関連18 blobを残す。`OBSERVATION_KIND=commands` は保存する観測だけを絞る。本家full HTTP/PG/Redis/workerの同時比較ではない。

## 実測

専用Compose `tira-432`、PostgreSQL `55472`、Redis `57432`。他sessionのサービス・DB・portは使用しない。

- PASS: 固定本家probe 213観測を実行、うちcommands 14件を保存・新実装と一致。
- PASS: stream単体10ファイル312件（固定source比較14件、broadcast回帰2件を含む）。broadcast回帰2件は修正前の非配送でREDを確認。
- PASS: `test/integration/streaming-lifecycle.test.ts` 14件。実Redis/listening WebSocketと明示clock。新規4件は全接続broadcast、aliasと不正frame、接続資格と10秒following更新、切断後pending facts refreshのdrain。
- PASS: `test/processes/posting-websocket.test.ts` 2件。通常HTTP子・worker、実PG/Redis・実token。認証済み2接続と未購読guestへのbroadcastを追加し、既存create/main/home/deletion/pollEnded、再接続・SIGTERM、upgrade中TCP resetも確認。
- PASS: 依存順build・typecheck、変更ファイルlint・SPDX・locale safety。

process試験では既存のpg並行query deprecation warningを表示するが、2件とも成功。warningの改修はこの変更に含めない。

## 維持する差異と残責任

既存のqueueStats Xev→共有reader置換、stream Redisの無再接続・終了時failure通知、1 MiB受信上限を維持する。未知channelのthrow→無視、JSON null frameの例外→無視も既存差異のまま。今回、これらの保証を広げる変更はない。

readNotificationは通知領域、各channelの業務は既存の担当Issueに残す。本資料は9 commandの境界・broadcast・既存lifecycleの通常運用比較であり、#189/#114全体や本番切替の完成を意味しない。

### CI追補: 過去の測定入力を保持

初回CIのcontractsで、過去のactor/user-hashtag測定が固定する `test/unit/stream/receiver.test.ts` のハッシュ変化により3件失敗した。追加broadcast回帰2件を新規 `commands-source.test.ts` へ移し、receiverファイルを元のSHA-256 `686310d3c8445efa1de8a1a74a7a20569918a5cdd2dabb1071bcb79bb2379244` へ完全に戻した。過去のreceipt・期待ハッシュ・drift検出は変更しない。移設後の近傍27件と、失敗した3つのcontract検査はすべて成功した（3/3、失敗・skipなし）。型検査とshippingも成功。
