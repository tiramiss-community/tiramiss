# チャットルームのライフサイクル

[#429](https://github.com/tiramiss-community/tiramiss/issues/429) は、ルームの作成・更新・削除と `show` / `owned` を通常 HTTP に接続する。親は [#190](https://github.com/tiramiss-community/tiramiss/issues/190)。`owned` の範囲と順序に [#305](https://github.com/tiramiss-community/tiramiss/issues/305) のページング計画を使う。本家基準は `8e07cf085adf7009583d234a208e30436f020e26`、着手時の develop は `40cac0c34f`。

| 入口 | 比較した契約 |
| --- | --- |
| `chat/rooms/create` | `write:chat`、移転済みの拒否、1 日 10 回の制限（ゲストの IP 制限は既定で有効）、説明の既定値、所有者と room の保存・表示 |
| `chat/rooms/update` | `write:chat`、所有者判定、片方のフィールドの更新、更新後の読取、空の変更で生じる固定本家の内部エラー |
| `chat/rooms/show` | `read:chat`、所有者、参加者、招待済み、モデレーターの閲覧、閲覧者のミュート・招待状態、第三者・未知 ID の同一エラー |
| `chat/rooms/owned` | `read:chat`、所有者のみ、両端の排他的境界、それぞれの端での ID 優先と日時カーソル、件数・並び順 |
| `chat/rooms/delete` | `write:chat`、所有者・モデレーター、参加者と所有者の Redis 未読状態、メッセージ・参加・招待の PostgreSQL CASCADE、`deleteChatRoom` の主体と削除時点の情報 |

監査記録は room の全保存列と owner の公開識別情報 `id`、`username`、`host` を保存する。削除確定後に追記を開始し、完了は HTTP 応答と独立して待機する。PostgreSQL が削除を拒否したときは行が残り、その前に実行した未読消去は反映される。監査追記を拒否したときも、成立済みの削除は 204 を返す。新実装は削除処理の入口で読み取ったモデレーター資格を監査にも使い、固定本家は削除後に資格を照会する。処理中に Role が変わる場合は比較範囲外とする。

## 実行比較

`test/integration/chat-rooms.test.ts` は、専用 PostgreSQL と Redis を使い、通常 composition の listen HTTP を叩く。[固定入力](../../../../packages/backend-next/test/fixtures/chat-rooms/manifest.json) のハッシュを照合し、固定本家の 5 endpoint の入力と callback、`ChatService`、`ChatEntityService`、`QueryService` の該当メソッドを同じ実 PostgreSQL・Redis で実行する。固定側は callback を直接呼び、Role、ID 生成、UserLite、監査記録窓口にテスト用の実装を渡す。新実装側では通常のトークン認証、Role 評価、HTTP エラー変換、UserLite 組み立て、監査の実保存も通る。fixture は上流の Git オブジェクトのバイト列を記録したもので、CI のテスト実行は上流 checkout を必要としない。

専用 DB と Redis を起動し、ルートから次を実行する。

```sh
pnpm --filter backend-upstream sync:check
pnpm --filter backend-upstream test
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/composition/http-app.test.ts
pnpm --filter backend-next test:integration test/integration/chat-rooms.test.ts
node scripts/check-shipping.mjs
```

物理定義は固定本家の Chat 系 5 Entity を同期する。検証用 DB に既存 migration を適用し、履歴と登録済みスキーマを照合する。招待・参加・退出・ミュートの更新は #430、メッセージ・既読・配信は #431、#433、#434、#469、#527 に続く。

Node.js 26.4.0 / pnpm 12.9.1 で Chat 結合 10 件と既存 HTTP の 2 件、HTTP composition 27 件、同期の単体 5 件、ビルド・型検査を確認した。固定入力 8 ファイルは対応する Git オブジェクトとバイト単位で一致した。台帳の生成・照合と台帳検証 11 件、共通入力の履歴を含む近傍の契約テスト 52 件も通過した。
