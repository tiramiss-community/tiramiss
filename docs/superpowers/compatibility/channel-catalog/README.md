# チャンネル一覧 API の比較 (#505)

比較元は Misskey `8e07cf085adf7009583d234a208e30436f020e26`。#502 のチャンネル描画と #305 のページングを使い、4 API を通常の HTTP アプリに登録した。

| API | 選択と順序 | 認証 |
| --- | --- | --- |
| `channels/search` | 有効なチャンネルの名前・説明を大文字小文字を区別せず照合する。既定は `nameAndDescription`。 `nameOnly` では説明を調べず、空文字列では照合条件を付けない。SQL のワイルドカード文字を文字どおりに扱う。 | ゲスト可 |
| `channels/owned` | 本人が所有する有効なチャンネル。 | 必須。外部トークンは `read:channels` |
| `channels/my-favorites` | 本人のお気に入り。アーカイブ済みも含み、順序と件数制限の指定はない。 | 必須。外部トークンは `read:channels` |
| `channels/featured` | 最終投稿日時がある有効なチャンネルを日時降順で最大10件返す。同一時刻の相対順には指定がない。 | ゲスト可 |

検索・所有の上限は既定5、範囲1–100。IDと日時の境界は排他的で、ID指定は日時指定に優先する。下限のみのときはID昇順、その他は降順。全APIは各チャンネルを個別に描画する。ゲストには関係フラグを出さず、認証済みの利用者には follow・favorite・mute の行の有無と互換用の `hasUnreadNote: false` を返す。固定本家の描画と同様、mute の期限は一覧からの描画時に評価しない。存在しない pinned Note のIDは応答に残り、描画済み Note は一覧に含まれない。

## 一覧描画の取得回数

一覧に含まれるIDを使って、follow・favorite・muteをテーブルごとに1回取得する。バナーと参照先の pinned Note もまとめて取得する。バナーのURL設定はページで共有する。ゲストは関係を読み込まず、空の一覧では描画用の取得を行わない。単一チャンネルのAPIは従来の個別描画を使う。

100件のHTTP検索で、関係のSELECTは各100回から1回、バナーは75回から1回、pinned Noteは34回から1回になった。1件と100件の応答で同じ描画を確認し、ゲストと空一覧では関係のSELECTが0回になることも検証した。

## 比較方法

[実 HTTP / PostgreSQL テスト](../../../../packages/backend-next/test/integration/channel-catalog.test.ts)は、migrationを適用した専用DBとRedisで通常アプリを起動する。本家の4 endpoint callback、`QueryService.makePaginationQuery`、`ChannelEntityService.pack`、`sqlLikeEscape` の固定ソースを同じPGの実Repositoryに接続し、正規のHTTP結果と比較する。[比較ハーネス](../../../../packages/backend-next/test/helpers/channel-catalog-source.ts)は固定ファイルのSHA-256を照合する。`ChannelEntityService.ts` のfixtureはファイル末尾の空行を除いている。ID codecは両側で共有し、source側のDrive URLは今回の保存URLの条件に限ったdoubleを使う。NestJSのサーバー起動、全Drive URL分岐、リードレプリカは測定範囲外。

HTTP側で、ゲスト・本人・scope・認証失敗・凍結・移行済みアカウント、GET 405、無効な入力、空の結果を確認する。保存したお気に入りは解除とチャンネル削除の直後に一覧へ反映する。異常な参照行を専用DBに作った場合、欠落バナーと欠落お気に入り先が固定本家の描画を失敗させ、新実装も500 `INTERNAL_ERROR` を返す。欠落お気に入り先については、新実装が明示的な診断を出すため、内部エラーの診断名・文字列が異なる。通常のFKによる削除は別ケースで確認する。

専用の [Compose](../../../../packages/backend-next/compose.test.yml) を起動して、リポジトリルートから次を実行する。

```sh
pnpm --filter backend-next... build
pnpm --filter backend-next test:integration test/integration/channel-catalog.test.ts
```

本家の `packMany` はIDで並べ替える別処理で、この4 endpointは呼び出さない。channel TLと利用者のfeatured Noteは #506 が担当する。
