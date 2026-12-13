# ユーザーミュートとリノートミュートの一覧（#418）

`POST /api/mute/list` と `POST /api/renote-mute/list` は、ネイティブ資格または `read:mutes` で認証した利用者が保存した行を返す。既定は30件、指定範囲は1〜100件。ID境界は排他的で、ID指定は日時指定に優先する。下限だけを指定した一覧は昇順になる。対象IDの作成日時と期限をISO文字列で返し、リノートミュートには `expiresAt` がない。

通常ミュートでは期限が過去または同時刻になっても、行が残っている間は一覧に表示され、対象ユーザーの `isMuted` にも反映される。再掲ミュートの `isRenoteMuted` と、follow/request/block・follow設定・memo はすべて認証した閲覧者に対する値になる。一般閲覧で対象ユーザーのメール、MFA、モデレーションメモ、本人専用設定を省く。詳細ユーザーの moderator 可視性は共通読取 #297 の規則に従う。

## 固定本家との比較

本家 `8e07cf085adf7009583d234a208e30436f020e26` の2 endpointの入力スキーマと callback、`QueryService.makePaginationQuery`、両 EntityService の `pack` / `packMany` をハッシュ検査して実行する。比較では同じ PostgreSQL に保存した行から本家の `UserEntityService.pack` / `packMany` と関係読取を実行し、通常の listening HTTP の JSON と照合した。固定source fixture の読み込み先は [比較用ヘルパー](../../../../packages/backend-next/test/helpers/user-mute-list-source.ts)。

IDの codec は両側で共用した。固定sourceの Role、emoji、装飾、ピンの補助サービスはロール未付与・絵文字なし・装飾なし・ピンなしのfixtureに対応する。比較範囲は保存済みローカルユーザー。本家の Nest HTTP と認証サーバー、レプリカ遅延、別プロセスによる並行削除は未測定。事前読込されたユーザーを含む行は、保存済みユーザーの内容が一致する状態で比較した。ピン・外部参照・Role を含む共通詳細描画の追加検証は [#297](../user-detail/README.md) を参照。

両一覧の空・複数ページ、上下両境界、日時指定とID優先、別の利用者による読取、期限の過去・同時刻・未来・未指定、入力不正・認証失敗・scope不足・凍結・移行済み利用者・GET拒否を検証した。単件 pack は行またはIDからの取得、匿名と認証済み閲覧者、既取得のユーザー描画、行なしを照合した。一括 pack は渡された行の順に描画した。一覧へのリクエスト前後で保存済みミュート行の全列が一致した。

## 再実行

専用 Compose を [backend-next の検証手順](../../../../packages/backend-next/README.md#検証) に沿って起動する。並行作業では専用ポートを環境変数に渡す。

```sh
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/composition/http-app.test.ts
pnpm --filter backend-next test:integration test/integration/user-mute-list.test.ts test/integration/user-detail.test.ts test/integration/user-mute.test.ts test/integration/user-relation.test.ts
node scripts/backend-contract-inventory.mjs --check
node scripts/check-shipping.mjs --base af5cedf86c
```

Node 26.4.0、pnpm 12.9.1、専用 PostgreSQL 18・Redis 8 で、新規HTTP/PGと pack の8件を含む結合64件、composition単体27件、build・typecheck・shippingが PASS。最初の実行でリノートミュートのfixture日時が未来になり、ID codec が現在時刻へ補正したため1件失敗した。fixtureを過去に揃えた後の再実行で全件PASS。既存の pg の並行 query に関する非推奨警告と、近傍のユーザー詳細テストからの remote instance 失敗ログはテスト結果に影響しなかった。

親 #182 の follow・block・worker は各担当で追跡する。
