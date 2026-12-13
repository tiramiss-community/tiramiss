# Featured ノートの読み取り（#494）

通常 HTTP の GET / POST `notes/featured` で global と channel の候補を読める。channel と user を選べるランキング reader は、後続の #506 の構成から利用できる。比較元は Misskey `8e07cf085adf7009583d234a208e30436f020e26`。[固定ソースと SHA-256](../../../../packages/backend-next/test/fixtures/featured-notes/manifest.json)

| 対象 | 固定本家で確認した契約 |
| --- | --- |
| ランキング | global / channel は3日、user は7日。2023-01-01 00:00 UTC を起点とする現在窓と直前窓で、各窓の逆順位 0 から threshold までを両端込みで読む。 |
| 重複と順序 | 本家は重複 ID の点数を平均し、Map のキーを挿入順で返す。先に現在窓の ID を入れ、直前窓で初めて出た ID を後ろに加える。平均点が ID 列に影響しないため、新 reader は ID のみを取得し、同じ順序で重複を除く。 |
| HTTP の候補取得 | global は各窓最大101件、channel は最大51件。global の候補 ID は空でも30分キャッシュし、channel は毎回 Redis から読む。欠落した投稿は読み飛ばし、DB で候補を補充しない。 |
| HTTP の選択 | `untilId` は排他的。閲覧者の mute と相手からの block は、作者・直接の返信先・直接の Renote 先を判定する。直接の作者関係の blocked-host と凍結、ゲストの UGC 設定を適用する。投稿 ID の降順で並べ、最後に `limit` を適用する。 |
| Redis 失敗 | 型不一致や切断済み接続で個別コマンドにエラーが返ると、成功した窓の候補だけを HTTP 200 で返す。global はこの部分結果や空結果も30分キャッシュする。 |

2026-12-13 のユーザー承認に基づく本家との差異として、新実装は両窓の読み取り成功を必要とする。個別コマンドが1件でも失敗した場合、結果欠落・不正な応答形式の場合、pipeline が reject した場合は、HTTP 500 `INTERNAL_ERROR` を返す。失敗時の部分結果や空配列はキャッシュせず、次の呼び出しで Redis を再取得する。正常に取得した空の global 結果は従来どおり30分キャッシュする。PostgreSQL は取得済みの候補 ID を解決するために使う。実 Redis では片窓・両窓の型不一致と切断済み接続を確認し、データ修復直後に新実装が完全な候補を返す時点で、固定本家は30分キャッシュの部分結果または空結果を返すことも確認した。[基本設計 第9節](../../specs/2026-10-15-misskey-backend-redesign-design.md#9-キャッシュ付きrepositoryと派生データ)・[PR #760](https://github.com/tiramiss-community/tiramiss/pull/760)

固定側の回帰試験は、コミットから抽出した `FeaturedService`、`notes/featured`、`QueryService` と `isUserRelated` を専用 PostgreSQL と Redis を使って実行する。両側に localhost の HTTP listener を起動し、成功時の Note ID 列・順序・キャッシュヘッダーと、認証・入力エラーの status / code を比較した。固定側の HTTP shell、token 解決、関係キャッシュ、Note ID の pack 射影はテスト用。POST の空文字列 `i` は匿名へ切り替わらず、両側とも 401 `AUTHENTICATION_FAILED` を返す。固定本家では null / 未指定だけが匿名になる。[固定本家の認証処理](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/server/api/AuthenticateService.ts#L44-L69)

新実装の Note 変換には既存 packMany reaction 選択と描画を使い、直接の Renote と引用先も確認した。Renote の試験は通常の `notes/create` から処理を開始し、書込み先と +5、新しい `notes/featured` の結果および per-user reader を確認した。

相手からの block の取得には違いがある。固定本家はプロセス内1分・Redis 30分の `userBlockedCache` を参照する。比較用 HTTP と新実装は PostgreSQL の block 行を都度読む。block の追加や解除直後、固定本家はキャッシュの更新と他プロセスへの反映まで前の値を返すことがある。固定本家はキャッシュに値があれば DB 障害中でも block 集合を取得できる一方、Redis の読み書き障害で取得に失敗する場合がある。新実装での block 集合の取得は、クエリ先の DB の状態に依存する。関係キャッシュの変更反映と障害時の同等性は #300 で追跡する。[固定本家の cache 設定](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/CacheService.ts#L94-L103)・[関係キャッシュ #300](https://github.com/tiramiss-community/tiramiss/issues/300)

#506 はユーザー別 featured の HTTP と channel timeline を担当する。残るランキング作業は reaction 加点、gallery、hashtag 読み取り、再構築。固定 Nest サーバー全体、Note JSON 全項目、キャッシュの多重プロセスでの鮮度は比較の範囲外。

専用 Compose の PostgreSQL と Redis を使用する。並行実行では `BACKEND_NEXT_TEST_DB_PORT` と `BACKEND_NEXT_TEST_REDIS_PORT` を割り当てる。

```sh
pnpm --filter backend-next typecheck
pnpm --filter backend-next test test/unit/composition/http-app.test.ts test/unit/note/featured.test.ts
pnpm --filter backend-next test:integration test/integration/featured-notes.test.ts test/integration/note-featured.test.ts
node --test scripts/featured-notes-contract.test.mjs
node scripts/check-shipping.mjs
```

型検査、単体2ファイル83件、結合2ファイル22件、shipping は PASS。結合の11件は #494 の固定ソース比較と producer-to-read 検証、11件は既存 Renote producer の回帰検証。結合実行で既存の PostgreSQL ドライバーの deprecation warning が出た。
