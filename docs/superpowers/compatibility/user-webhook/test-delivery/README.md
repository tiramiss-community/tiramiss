# 利用者 Webhook のテスト送信（#444）

通常 HTTP の `POST /api/i/webhooks/test` で本人のフックをテストする。ネイティブ資格情報を要求し、本番では本家と同じ利用者ごとの 15 分 / 60 回の枠に実効 Role の係数を適用する。停止中のフックや、対象イベントを購読していないフックでもテストできる。未知 ID と他人のフックは同じ `NO_SUCH_WEBHOOK` を返す。

投稿 4 種はダミーの Note を送る。入れ子の返信先は簡易形式、リノート元は詳細形式を使う。`follow` / `unfollow` は UserDetailedNotMe、`followed` は UserLite のダミーを使う。`reaction` は所有確認後に 204 を返し、ジョブを作らない。本家のダミー表示と同様に、ダミー ID による業務データの読み取りは発生しない。

結果が 204 のとき、配送依頼を開始した後も API はキューの応答や外部応答を待たない。HTTP の終了時に開始済みのキュー操作を待ち、投入失敗はフック ID とイベント種別で診断する。配送は既存の `userWebhookDeliver` を 1 試行で使い、配送先の 429 も初回で failed になる。試行の結果は既存 worker が元のフックの `latestStatus` / `latestSentAt` に書く。

`override` は URL と secret に一時値を適用する。保存済みの設定は保持する。固定本家との差異として、適用対象を API スキーマで宣言された `url` と `secret` に限定することをユーザーが承認した。

## 比較と再現

[観測値](observations.json) は固定本家 `8e07cf085adf7009583d234a208e30436f020e26` の入力検証、endpoint、WebhookTestService、キュー作成、配送 processor の実メソッドを抽出して採取した。時計・UUID、フック取得、キュー、外部 HTTP、状態更新の境界を fixture に固定した。固定本家サーバー全体の起動と認証は観測対象外。通常 HTTP 認証と本番 rate limiter は新実装で実測する。

新実装は通常の TCP/HTTP に実トークンでアクセスし、PostgreSQL の保存行、Redis 上の 7 ジョブ、通常 worker からローカル HTTP へ届く本文・ヘッダー・送信回数、各フックの結果更新を照合する。時刻・ID・宛先は実測値に置き換え、ダミーの日時は生成時点とサービス初期化時点からの差も検証する。設定の保存値、他人・未知 ID、不正入力、reaction の非投入、配送失敗、非待機の投入失敗も確認する。

[専用 PostgreSQL・Redis の準備](../../../../../packages/backend-next/README.md#検証)後、repo root で実行する。

```sh
node docs/superpowers/compatibility/user-webhook/test-delivery/source-probe.mjs --check
pnpm --filter backend-next test:integration test/integration/user-webhook-test-delivery.test.ts
```

固定観測17件、通常 HTTP・実依存を使う近傍3ファイル42件（新規4件）、近傍単体2ファイル43件を検証した。[入力ハッシュと対応表の根拠](evidence.json)

業務からの発火条件の比較は [#445](https://github.com/tiramiss-community/tiramiss/issues/445) が追跡する。
