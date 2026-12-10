# Channel follow・購読一覧（#503）

固定本家 `misskey-dev/misskey@8e07cf085adf7009583d234a208e30436f020e26`、develop 基点 `ed9823a42a29f414bd42ba20a3091f52a0b298a7` からの限定移植。対象は `channels/follow`・`unfollow`・`followed`、ChannelFollowing の保存、購読キャッシュと internal イベント、次投稿の TL 候補への反映。親 #187/#114 全体は未完了。

## 契約

follow は関係の insert 成功後に `followChannel`、unfollow は delete 後に `unfollowChannel` を非待機で発行する。本家と同じエラー UUID を保持し、一意制約違反は `ALREADY_FOLLOWING`、通常の保存失敗ではイベントを発行しない。解除済みの再解除も成功して通知する。本家の当該経路にない channel counter 更新は追加しない。

更新は `write:channels`、一覧は `read:channels` を要求し、suspended を拒否する。移行済み本人は更新を拒否するが一覧は利用できる。followed は followeeId（チャンネル ID）で既定5件、最大100件をページングし、since のみは昇順、それ以外は降順。ID cursor を date より優先し、date=0 を境界に使わない本家の共通ルールを維持する。関係の作成 ID による並べ替えや `packMany` のソートは用いない。

描画は既存の `renderChannel` と channel management 材料読取を使い、閲覧者の following/favorite/muting と互換用 `hasUnreadNote: false`、pin ID を含む。compact 応答にも本家と同じ pin 行読取を実行し、詳細 Note 本文は含めない。期限切れ mute も保存行があれば true とする。

購読キャッシュは `kvcache:userFollowingChannels:<userId>`、Redis30分・メモリ1分、集合を JSON 配列で保存する。follow 通知で DB から refresh、unfollow 通知でメモリと Redis を delete する。既存 mute と基盤実装を共有し、名前空間と通知種別は分離する。DB への縮退は行わず、取得失敗は呼出元へ返す。非待機通知・refresh の失敗は診断し、停止時に開始済み処理を待機・購読解除する。

## 比較と実測

`test/fixtures/channel-follow/*.ts.txt` は固定 Git オブジェクトから取得した literal source。`test/helpers/channel-follow-source.ts` が SHA-256 を検査して本家の follow/unfollow endpoint callback、ChannelFollowingService の follow/unfollow/onMessage、followed callback と QueryService のページングを抽出・実行する。保存・通知・ID の collaborators は明示 double であり、本家 full server/PG の測定ではない。

- 近傍単体4ファイル89件 PASS。単体は保存→イベント順、重複・不存在、解除再試行を本家と比較し、TTL、refresh/delete、Redis取得失敗、開始済み処理の終了待機を検証する。既存 channel management/mute と通常 HTTP composition の近傍単体も実行する。
- `test/integration/channel-follow.test.ts` は通常 listening HTTP と実 PostgreSQL/Redis の15件。本家 followed callback/QueryService を同じ実 Repository に接続した8入力との ID 順比較、credentials/scope/suspended/moved、viewer 分離、compact pin 読取失敗、保存失敗、counter 不変、キャッシュの実 writer 反映を含む。
- 次投稿の検証は API の follow/unfollow から既存 `createNoteTimelineReader.channelFollowers` と `planNoteTimelines` へ接続する。ChannelFollowing を直接注入しただけの比較とは分ける。投稿処理全体の再測定を主張しない。
- Node24.17.0、TypeScript6.0.2、pnpm12.9.1。専用 Compose `backend-next-503`、PG55503/Redis56503を利用。既存 channel management/mute 結合55件も PASS。build/typecheck/sync と changed-file lint/SPDX/locale を実行する。

再実行（専用PG/Redisを起動後）:

```sh
pnpm --filter backend-next test test/unit/channel/follow.test.ts test/unit/channel-mute.test.ts test/unit/channel/management.test.ts test/unit/composition/http-app.test.ts
BACKEND_NEXT_TEST_DB_PORT=55503 BACKEND_NEXT_TEST_REDIS_PORT=56503 pnpm --filter backend-next test:integration test/integration/channel-follow.test.ts test/integration/channel-management.test.ts test/integration/channel-mute.test.ts
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-upstream sync:check
node scripts/check-shipping.mjs --base origin/develop
```

## 残る範囲

WS受信・follow通知後の既存WSの10秒 facts更新、ChannelFollowingService.list の joinUser/joinBannerFile 全 caller、全関係 cache は #300 と各 stream 所有者へ残す。購読一覧のバナー描画は既存 #502 の材料読取を使い、本比較で Drive URL 全条件の本家差分を再測定していない。replica 遅延・跨る同時更新・厳密な通知順序保証は追加しない。mute/list #504、一覧/packMany #505、TL/featured #506、投稿全体の完了を意味しない。

## #726 との積み重ね

#727 は #726 の `b5113faf8ab8ffda4d2c78dba73ab3133f777c9a` を通常 merge で取り込む。#726 を develop にマージした後、#727 の base を develop に戻す。双方の inventory 行を ID ごとに保持し、生成物を再生成した。

積み重ねた結果で近傍単体91件、実 HTTP/PG/Redis79件、inventory/両 channel 比較記録/差分記録の契約41件、build/typecheck と shipping が PASS。`stack-from-follow.json`・`stack-from-mute.json` は同じ現在入力から各 PR の完全な旧入力へ戻す限定差分であり、過去の測定値・hashを変更しない。#728 のロール変更は依存に含めない。

`stack-net-predecessor.json` は共通 develop 基点から #726+#727 を一つの成分として復元する差分を保持する。component identity/drift の専用契約17件を追加し、過去の個別入力と積み重ねた現在入力の両方を検査する。

## レビュー判断

固定本家の followed は `Promise.all(followings.map(x => pack(x.followeeId, me)))` であり、本 slice はその取得境界を維持する。最大100件の各 channel 材料を取得してから純粋な `renderChannel` へ渡す。共通の `packMany` 材料取得へ変更すると、空の一覧や pin のない行でも Note/関係表を照会し、本家では成功する条件で失敗し得る。取得責任は UseCase/参照処理に残し、描画中のDB取得は行わない。DB往復回数の一括化は、この選択的な取得と不存在・失敗の振る舞いを比較する変更として扱う。追加の実HTTP/PG検証では、空一覧で Channel 表が不在でも成功し、pinなしでは Note 表が不在でも成功することを確認する。

本家 `RedisKVCache.refresh` も読取後に `set` し、競合する delete の後へ古い読取が完了する場合がある。今回の共通化では元の mute と固定本家の挙動を維持し、世代管理や通知の厳密順序保証を追加しない。TTL・refresh/delete の通常経路と終了時の開始済み処理待機を比較範囲とし、競合時の即時整合性を主張しない。
