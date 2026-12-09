# clip/channel の接続互換比較（#463）

先行 #354 と #462（PR #720）は develop にマージ済み。製品コードは develop `e90b6455e470f1dcbc750f9f6e5df8ca1d377752` の既存実装を使い、今回の変更は比較テスト・資料・対応表に限定する。固定本家は `8e07cf085adf7009583d234a208e30436f020e26`。[#462 の契約と既知差異](README.md)を引き継ぐ。

## 完了条件と証拠

| #463 の条件 | 固定本家との比較 | 通常の新実装経路 |
| --- | --- | --- |
| clip の公開・所有・通知の無payload化 | 既存9 source入力を実Redis→WSへ流し、接続応答と全wire JSONを照合。private所有者/他者/匿名、公開→非公開後の既存購読、未知eventを含む | 既存 `collection-streams.test.ts` の通常 clips/update/delete によるprivate/public通知と初期privacy gate。新規比較では clips/create/update/delete と同ID置換を通す |
| channel のID・mute上書き・投稿filter・非配信 | 既存37 source入力を同じWS比較へ入力。別ID、不正/欠落/不存在ID、direct mute上書き、別channelのrenote mute、user mute/block、可視性、hide、myReaction等のJSONを照合 | HTTP channels/mute/createで2channelをmuteし、HTTP notes/createの直接投稿と同channel renoteは受信、別channelのrenote/quoteは非配信。匿名は同じ投稿を受信し、未存在ID購読へは配信しない |
| 削除・対象消失・解除 | #462 sourceには不存在clip拒否とdispose後の無配信を含む。処理中reactionとdisposeの既知差異は変更しない | 実HTTP clip削除後にDB消失とdeleted/nullを確認し、所有者/匿名の新規購読を拒否。実HTTP note削除はnoteUpdatedへ届き、channelの新規note eventを追加しない。同ID置換と明示disconnect後は旧対象のHTTP投稿・更新を配信しない |

`collection-source-websocket.test.ts` の1 testは46入力（37 channel + 9 clip）をそれぞれ独立した実WebSocket接続で比較する。本家側は既存probeのliteral source実行で、Nest/Repository/clock/transport/reactionはdouble。新実装側も認証・関係facts・clip読取・reactionは同じ固定入力を返すdoubleで、受信器・filter・registry・Redis/WSは実物。clipの入力にある無視対象body/未知eventも再現するため、その3eventはraw Redis publicationを使う。channelは既存notes producerを使う。これは本家full HTTP/PG/Redis serverの同時比較ではない。

非配信は固定sleepで判断しない。source比較ではpass-through wrapperで本物のconnection.publish完了を観測し、その後のping/pongまで読む。通常HTTP比較ではpost-save/deleteの完了後、同じpubsub publisherのbroadcastが各socketへ届くまで待つ。同ID置換は、同じIDの古いconnectedを誤認せず、新しいackの個数が増えるまで待つ。

`collection-comparison.test.ts` の3 testは実PostgreSQL・main Redis・独立pubsub Redis・listening HTTP/WSを使う。User/Profile/Metaと2channelはDBへ準備し、channel管理API #502の完成には依存しない。channelには初期存在判定がなく、存在しないIDもackする固定本家契約を実WSで確認する。channel削除API・全channel管理・通常worker/remote ingestの検証は含めない。

## 実測と再実行

2026-12-09、Node 24.17.0 / pnpm 12.9.1、専用Compose `tiramiss-463`（PG55463 / Redis57463 / pubsub58463）で実測した。

- 既存upstream probeの再測定: 37 channel + 9 clip、pending-reaction lifecycle 1。出力は既存 `source-cases.json` とバイト単位で一致し、元のfixtureと測定履歴を変更しない。
- 既存collection単体: 48 PASS。
- 新規source wire比較1 + 新規通常HTTP比較3 + 既存通常HTTP/WS3: 7 PASS。
- backend-nextとworkspace依存のbuild/typecheck: PASS。
- direct-channel mute上書きだけを一時的に外した回帰注入: source wire比較と通常HTTP mute比較の2件が期待通りFAIL。製品コードを復元して上記7件がPASS。
- pgの既存並列query deprecation warningを観測。広域テストと本家full server/processの再測定は未実施。

測定入力のhashとコマンドは [comparison-evidence.json](comparison-evidence.json) に残す。`comparison-predecessor.json` はこの比較に伴う4行と生成物だけの更新を、直前の共有台帳へ復元する記録である。後続の台帳更新は過去の測定結果の付け替えを意味しない。

```sh
UPSTREAM_ROOT="$PWD" OUTPUT_FILE=/tmp/collection463-source.json \
  node docs/superpowers/compatibility/stream/collections/upstream-probe.mjs
cmp /tmp/collection463-source.json docs/superpowers/compatibility/stream/collections/source-cases.json
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/stream/collections.test.ts
BACKEND_NEXT_TEST_DB_PORT=55463 BACKEND_NEXT_TEST_REDIS_PORT=57463 \
  BACKEND_NEXT_TEST_PUBSUB_REDIS_PORT=58463 \
  docker compose -p tiramiss-463 -f packages/backend-next/compose.test.yml up -d --wait postgres redis redis-pubsub
BACKEND_NEXT_TEST_DB_PORT=55463 BACKEND_NEXT_TEST_REDIS_PORT=57463 \
  BACKEND_NEXT_TEST_PUBSUB_REDIS_PORT=58463 \
  pnpm --filter backend-next test:integration \
    test/integration/collection-source-websocket.test.ts \
    test/integration/collection-comparison.test.ts \
    test/integration/collection-streams.test.ts
node --test scripts/collection-comparison-contract.test.mjs
node scripts/check-shipping.mjs --base origin/develop
```

#463 の限定した比較を完了範囲とする。親 #187/#189/#114、clip所属/favorite/readやchannel管理の全体完成を意味しない。新たな製品挙動・意図的差異は追加していない。
