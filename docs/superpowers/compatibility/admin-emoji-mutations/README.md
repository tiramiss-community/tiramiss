# 管理絵文字の追加・更新・削除（#519）

親 #194、全体 #114。#304 の公開絵文字、#279 の Drive 参照、#432 の WebSocket が利用できる。比較した本家は `8e07cf085adf7009583d234a208e30436f020e26`。新実装の基準は `e74afa2daabc68beea65eee0ba36adf69b654560`。

- `admin/emoji/add` は Drive ID、ローカル名重複、元ファイル型をこの順で調べる。派生 URL と型は個別に元ファイルへフォールバックする。名前が同じリモート絵文字は追加を妨げない。
- `admin/emoji/update` は ID でリモート行も取得でき、名前のみの場合はローカル行を取得する。絵文字の取得前に指定された Drive ファイルを確認する。固定本家は更新時に画像型を制限しない。省略した属性は保持し、明示した null はカテゴリとライセンスを解除する。ID と名前を同時に渡した更新では、固定本家の `anyOf` と同じ入力判定になる。改名時は変更前の `emojiDeleted` に続けて変更後の `emojiAdded` を配信し、その他の更新は `emojiUpdated` を配信する。
- `admin/emoji/delete` は固定本家が実際に返す不存在時の 500 に一致する。一括削除は重複・不存在を読み飛ばし、空の結果でも `emojiDeleted` を配信する。途中の DB 失敗では先行する削除と各監査の開始が残り、その呼び出しからはリフレッシュと通知が発生しない。再試行は残る行を処理する。
- 監査は `addCustomEmoji`、`updateCustomEmoji`、`deleteCustomEmoji` を共通 appender へ渡す。通常時の local キャッシュリフレッシュは HTTP 内メモリと Redis キーを置き直す。リフレッシュ、配信、監査は本家と同様に非待機で、backend-next は開始済み処理を HTTP 終了時に待って失敗を診断する。単一プロセス内の local キャッシュ再充填とリフレッシュは、古い読み取り結果で新しい値を上書きしない順に実行する。Redis 書き込みの応答待ちでも温キャッシュの読み取りと後続のメモリ更新は進行する。

固定 endpoint の schema と callback、`CustomEmojiService` の該当メソッド、`EmojiEntityService` の detailed packer、認可 fragment をテストで実行する。source 側は専用の別 PostgreSQL に実際に保存し、ID、時刻差、cache・broadcast・audit の呼び出し境界をテスト側で扱う。backend-next 側は通常構成で listen し、実トークン・実 PostgreSQL・実 Redis、本家形式のゲスト WebSocket メッセージと監査 JSONB を比較する。source 側の full HTTP/Redis/WS、レプリカ遅延、別プロセスに残るメモリキャッシュの即時反映、近接する並行名変更・追加は未測定。ローカル同名判定は本家の事前確認であり、nullable host を含む既存の一意制約は同時追加全体を直列化しない。リモート絵文字取込、ZIP インポート、属性一括編集は個別の担当に残る。

固定入力は `test/fixtures/admin-emoji-mutations/manifest.json` と既存の `test/fixtures/admin-emojis/manifest.json` に記録する。既存比較の入力は `compatibility-predecessor.json` から復元する。再現コマンドは repo root で実行する。

```sh
export BACKEND_NEXT_TEST_DB_PORT=57519 BACKEND_NEXT_TEST_REDIS_PORT=58519 BACKEND_NEXT_TEST_PUBSUB_REDIS_PORT=58520
docker compose -p backend-next-wave-519 -f packages/backend-next/compose.test.yml up -d --wait postgres redis redis-pubsub
pnpm --filter backend-next... build
pnpm --filter backend-next typecheck
pnpm --filter backend-upstream sync:check
pnpm --filter backend-next test test/unit/emoji/admin.test.ts test/unit/actor-emoji-cache.test.ts test/unit/http/public-emojis-api.test.ts test/unit/composition/http-app.test.ts
pnpm --filter backend-next test:integration test/integration/admin-emoji-mutations.test.ts test/integration/admin-emojis.test.ts test/integration/public-emojis.test.ts test/integration/actor-emoji-cache.test.ts test/integration/actor-emoji-cache-batch.test.ts
node --test scripts/admin-emojis-contract.test.mjs scripts/public-emojis-contract.test.mjs scripts/actor-emoji-cache-evidence.test.mjs
node scripts/check-shipping.mjs --base e74afa2daabc68beea65eee0ba36adf69b654560
docker compose -p backend-next-wave-519 -f packages/backend-next/compose.test.yml down
```

単体44件、追加比較26件と近傍結合150件、近傍の比較台帳47件、build・typecheck・upstream sync・shipping は PASS。初回の追加比較は source 抽出ヘルパーの TypeScript strict 出力で停止し、次回は Drive fixture の必須フラグの欠落で停止した。単体の既知ルート一覧と対応する既存証跡の投影にも追加ルートを反映した。修正後の比較結果を採用した。
