# Registry #405

固定本家 `misskey-dev/misskey@8e07cf085adf7009583d234a208e30436f020e26` の `RegistryApiService`、8 endpoint callback、`paramDef` と `RegistryItem` を比較する。新実装の基点は `97dcecd005`。通常の `createBackendHttpApp` が全8 APIを登録し、既存認証と main stream 配送を使う。

`source-probe.mjs` は Git blob から TypeScript AST で取り出した literal method / callback / schema を実行する。`corpus.json` の39操作を `observations.json` に記録し、単体と listening HTTP/実PG/Redis/main WebSocket が同じ入力を消費する。旧 backend の full server / PG は測定していない。source 側の Repository、ID、時刻、イベント発行は明示 double。HTTP の認証・認可と source の callback 比較は区別する。

対象は user/domain/順序を含む完全一致 scope/key、JSON の各型と型名、既存行のIDを保持する更新、削除、未存在の応答、updatedAt、native token の任意 domain、App と standalone token の ID ごとの domain 上書き、secure な scopes-with-domain。保存失敗・拒否時は通知せず、domain が null の set だけ registryUpdated を発行する。remove は通知しない。Redis 発行失敗は診断し、保存成功を失敗へ変えず、開始済み通知を HTTP 停止時に待つ。

本家の空 domain 非対称（set/remove は NULL を検索するが insert/get は空文字を保持）、null 値 get の204、scope を `.` で連結して列挙時だけ重複除去する処理を維持する。SQL にソート指定はなく配列列挙順を新しく保証しない。本家 Entity に複合一意制約はなく、set は find→update/insert。新しい一意制約や競合時の厳密 atomic upsert は追加しない。

再現:

```sh
node docs/superpowers/compatibility/registry/source-probe.mjs --check
pnpm --filter backend-upstream sync:check
pnpm --filter backend-upstream test
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/registry.test.ts test/unit/access test/unit/http/api-endpoint.test.ts test/unit/composition/http-app.test.ts
BACKEND_NEXT_TEST_DB_PORT=55542 BACKEND_NEXT_TEST_REDIS_PORT=56489 pnpm --filter backend-next test:integration test/integration/registry.test.ts test/integration/user-memo.test.ts test/integration/migrations.test.ts
node --test scripts/registry-contract.test.mjs
node scripts/backend-contract-inventory.mjs --check
node scripts/check-shipping.mjs --base 97dcecd005
```

専用依存は `backend-next-405` Compose project の PG/Redis を使用。最終結果と入力 hash は `current-evidence.json` に記録する。#180 の詳細表示・プロフィール等と親 #114 の完成を意味しない。

## Web review の追補

scope 一覧は scope/domain、keys 一覧は key だけを取得する。本家の SELECT と同じく不要な JSON 値を読み込まず、実行された PG SELECT を実 HTTP テストで検査する。修正後の入力 hash・近傍検証は `review-projection-followup.json` に記録する。

`favorites-list-97dcec.json` と `registry-with-favorites-97dcec.json` は、#654 と本作業を同じ基点で組み合わせた際に既存の厳密な比較記録を維持するための有限な projection 記録。既知の差分を完全一致で戻す用途だけに使い、favorites の製品コード・現在の台帳状態をこの PR で変更するものではない。総括が4本合成で必要性を検証した記録を、そのまま同梱する。
