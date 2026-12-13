# チャンネル TL とユーザー featured ノート（#506）

通常 HTTP に POST `channels/timeline` と GET / POST `users/featured-notes` を接続した。固定本家は Misskey `8e07cf085adf7009583d234a208e30436f020e26`。[比較ソースと SHA-256](../../../../packages/backend-next/test/fixtures/channel-note-views/manifest.json)

| 対象 | 固定本家と実測した契約 |
| --- | --- |
| チャンネルの存在とカーソル | 不明な ID は HTTP 400 `NO_SUCH_CHANNEL`。既存のアーカイブ・センシティブなチャンネルも読める。ID と日付は上下限それぞれで ID を優先し、両端が排他的。since のみなら昇順、until があると降順。 |
| チャンネル fanout と DB | fanout 有効時は専用 timeline Redis の `list:channelTimeline:<id>` を読み、候補を重複除去して順に解決する。空や候補不足で PostgreSQL を読む。チャンネル TL の読み取りはグローバルの fallback フラグに依存しない。`allowPartial` が有効なら Redis の候補が得られた時点で返せる。型不一致の Redis list は HTTP 500。キーを修復した次のリクエストで通常経路に復帰する。 |
| チャンネルの公開と関係 | ゲスト UGC 設定を両経路に適用し、閲覧者の mute と相手からの block、mute instance、凍結、blocked host を確認した。表示中のチャンネル自身の mute は除外に使わず、別の mute 対象チャンネルへの Renote・引用は除外する。fanout は channel mute cache と純粋 Renote の mute を使う。DB 経路は有効期限内の channel mute と `renoteChannelId` を使う。 |
| ユーザー featured の候補 | 現在と直前の7日窓から各51件までを読み、重複を除いて Note ID 降順に並べる。`untilId` は排他的。候補数を先に `limit`（既定10、最大100）で制限し、欠落や除外で減った結果は補充しない。相手からの block は対象ユーザーのランキング取得前に判定する。 |
| ユーザー featured の公開と関係 | blocked host と凍結を候補から除外し、incoming block は作者と直接の関連作者、通常の mute は作者と異なる返信先・Renote 先に適用する。不可視の候補は Note ID を保持したまま本文を隠す。ゲストの `none` は pack 時に隠し、`local` では候補にあるリモート Note も残る。匿名 GET の cache header は `public, max-age=3600`。 |
| 空ランキングと失敗 | 通常の空ランキングは HTTP 200 と空配列。本家は Redis コマンド単位の失敗で成功窓の候補を返す。新実装は #760 で承認された通り全窓の成功を必要とし、型不一致を HTTP 500 `INTERNAL_ERROR` として返す。修復直後にランキングを再取得する。 |

共有のチャンネル関連判定は #187 が所有する。fanout は投稿自体のチャンネルと、そこから直接参照する別チャンネルの Renote 元を判定する。返信先や二段以上の参照のチャンネルは判定対象に含まれない。同じ predicate を channel および公開 TL の fanout で使う。

比較用サーバーは固定本家の endpoint、QueryService、FanoutTimelineEndpointService、FanoutTimelineService、ChannelMutingService、FeaturedService、関係判定と不可視判定を読み込む。テスト用の HTTP shell と認証解決、関係キャッシュの DB projection、Note の比較用 projection、ActiveUsersChart の double を使う。両側の listener は同じ専用 PostgreSQL と Redis に接続する。通常の `notes/create` から channel 投稿と Renote を行い、専用 timeline Redis の配送と通常 Redis のユーザー別加点、各 HTTP の結果を検証した。[結合試験](../../../../packages/backend-next/test/integration/channel-note-views.test.ts)

比較の範囲は Note ID と順序、主要 status・code・cache header、本文のマスク、代表的な reply・Renote 描画。固定 Nest サーバー全体と Note JSON の全項目は比較外。関係キャッシュのプロセス間鮮度と障害差は #300、読み取りのアクティブユーザー集計は #200、WebSocket は #462 で追跡する。今回の実装・比較は親 #187 / #114 の一部で、親の残作業は各 Issue に従う。[関係キャッシュ #300](https://github.com/tiramiss-community/tiramiss/issues/300)・[チャート #200](https://github.com/tiramiss-community/tiramiss/issues/200)・[clip と channel stream #462](https://github.com/tiramiss-community/tiramiss/issues/462)

## 再現

専用 Compose の PostgreSQL と Redis を使用する。並行時は `BACKEND_NEXT_TEST_DB_PORT` と `BACKEND_NEXT_TEST_REDIS_PORT` を指定する。

```sh
pnpm --filter backend-next typecheck
pnpm --filter backend-next test test/unit/composition/http-app.test.ts test/unit/note/featured.test.ts
pnpm --filter backend-next test:integration test/integration/channel-note-views.test.ts test/integration/public-timelines.test.ts test/integration/featured-notes.test.ts test/integration/note-featured.test.ts
node --test scripts/channel-note-views-contract.test.mjs
node scripts/backend-contract-inventory.mjs --check
node scripts/check-shipping.mjs
```

型検査 PASS。単体2ファイル83件、結合4ファイル46件 PASS。結合のうち新規比較13件、既存の公開 TL と featured の回帰33件。結合時に PostgreSQL ドライバーから既存の deprecation warning が出た。
