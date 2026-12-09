# clip/channel WebSocket (#462)

固定本家は `8e07cf085adf7009583d234a208e30436f020e26`、実装の開始点は develop `c3e5797b6d`。親は #187、共通 channel 登録 #354 と clip 管理 #461 を利用する。

`clip` は購読開始時に存在・公開・所有者を確認し、`clipStream:<id>` の updated/deleted だけを null body で送る。private 状態での新規購読は非所有者・匿名を拒否する。公開中に購読済みの接続には、非公開化後も更新・削除の null 通知だけが購読解除まで届く。この初期判定の契約は固定本家 [ClipChannel.init/onEvent](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/server/api/stream/channels/clip.ts#L30) に従い、公開状態のイベントごとの再判定を追加しない。channel は文字列 channelId を購読し、存在確認や follow は要求しない。非文字列・欠落 channelId は本家の void init と同じく connected を返すが配信しない。clip の不正入力・不存在・非所有 private は接続応答を返さない。

channel の note は ID、可視性、mute/block、ログイン要求と本文 hiding を確認し、pure renote の myReaction を受信者ごとに付ける。直接閲覧している channel 自体の mute は無視し、renote 先の別 channel mute は維持する。snapshot を複製し、処理済みの購読解除・同 ID 置換または socket close 後は送信しない。通常 adapter は frame と publication を同じキューで処理するため、反応取得の待機中に届いた解除 frame は先行 publication の完了後に処理され、その前の note は届き得る。受信時の即時取消は保証しない。本家 [ChannelChannel.dispose](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/server/api/stream/channels/channel.ts#L108) は listener を外すだけで、[Channel.send](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/server/api/stream/channel.ts#L134) も購読状態を再確認しない。固定 source では処理中の reaction が dispose 後に完了して1 noteを送ることを追加観測し、既存の新実装の送信 guard は処理済み解除後の送信を防ぐことを unit test で確認する。既存の10秒関係更新と本文 hiding 用 following 読取を利用する。

`upstream-probe.mjs` は指定 repository の固定 Git blob を取得して channel/clip、本家の共通可視性・mute・hiding メソッドを実行する。`source-cases.json` の37 channel / 9 clip 入出力と pending reaction の1 lifecycle 観測を unit test に渡す。Nest/Repository、clock、reaction lookup、transport は明示 double。channel の connected 可否は本家 Connection の `initResult !== false` に従い、listener の有無とは区別する。本家 full HTTP/PG/Redis server の起動比較ではない。

```sh
UPSTREAM_ROOT=/path/with/pinned/git/objects node docs/superpowers/compatibility/stream/collections/upstream-probe.mjs
pnpm --filter backend-next test test/unit/stream/collections.test.ts
pnpm --filter backend-next test:integration test/integration/collection-streams.test.ts
```

実依存の3 test は専用 PostgreSQL 18・main Redis 8・別 pubsub Redis 8 と listening HTTP/WebSocket を使用する。通常 clips/update/delete を private 所有者/他者/匿名と public 購読で観測し、先頭即時・3秒静穏後末尾通知と削除時取消、null body、切断後非配信を確認する。通常 notes/create から別 ID への非配信、guest/認証済み配信、保存済み反応の myReaction、保存済み author mute と切断を確認する。本家 source の null event と channel note の選択した公開フィールドも照合する。反応 row はテスト準備で保存し、reaction API の完了を主張しない。公開から非公開への更新後、既存購読には null の updated/deleted が届き、新規匿名購読は拒否されることも確認する。正確な timer 境界は既存 #461 の source timer4/unit test を併用する。

初期 clip 判定だけは既存 `readFromPrimary` を使い、replica の古い公開状態から新規購読を許可しない。本家の既定 repository SELECT と比較した読取鮮度の限定した強化であり、接続後の再判定や他の streaming read のルーティングは変えない。実 PG test では public→private を保存してから replication flag を明示注入し、primary query runner を選択して新規購読を拒否することを確認する。実 standby 遅延の再測定ではない。

2026-12-09 の検証: source45入力とpending初期化の計46件・stream/clip近傍468・実 HTTP/PG/Redis/WS 2 件、package build/typecheck が PASS。最初の実依存実行は helper が mute/create の HTTP204 を200と誤って期待したため1失敗し、期待を修正して再実行した。pg の既存並列 query deprecation warning を観測した。広域テスト、本家 full server、process の再計測は今回の範囲に含めない。

clip 所属/favorite #500・clip 閲覧 #501、channel管理/一覧、他 channel と親 #187/#189/#114 の完了は別に判断する。schema/API 型定義・manifest の変更はない。既存の stream payload 上限/Redis 障害時停止などの意図的差異は維持する。

Web レビュー追補: 初回 source45/近傍468/実依存2の記録は上記の実行時点の履歴。追加 source は public→private と dispose 中 reaction、追加 unit を含む collection48、実依存3 が PASS。primary test は修正前に slave runner を選ぶ RED を確認し、初期 clip 読取だけ変更して GREEN とした。既存選択streamの import prefix を壊した初回 CI shard3 は、並びを保持する修正後に PASS。CodeRabbit の3指摘を本家の契約・キュー境界と照合し、共通 adapter の順序は維持した。
