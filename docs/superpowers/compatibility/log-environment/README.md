# 通常ログの環境指定（#578 の限定追補）

統合基準 `6a8fba2ff88d5d6c90109568f177d6db4a5aeec4`（PR #685）。固定本家は `misskey-dev/misskey@8e07cf085adf7009583d234a208e30436f020e26`。機械同期の基準を更新しない。親 #138、全体 #114、台帳 #135 と #578 は未完了のまま残す。

`MK_QUIET` が空でないとき、または `NODE_ENV=test` のとき、通常ログを抑止する。quiet は verbose・共通 level・domain 設定より先に判定し、fields の正規化も実行しない。`MK_VERBOSE` が空でないとき、明示的な `off` を維持したまま他の閾値を debug に下げる。`0` / `false` という文字列も本家と同じく有効となる。未指定時は production が info、それ以外が debug。既存の最長 domain 一致とドット境界を維持する。

実現箇所は `packages/backend-next/src/platform/logger.ts`。起動前の logger と設定読込後の logger の両方へ適用する。通常 Supervisor の fork が環境を継承し、HTTP/worker はそれぞれ logger を作成する。環境指定をログ専用の第4引数へ注入でき、既存の業務診断テストは共通 `test/helpers/logger.ts` で非 quiet 環境を明示する。process helper も既定の試験環境を development として明示し、`NODE_ENV=test` を検証する caller は上書きする。製品の自動 quiet を解除するテスト専用分岐はない。

## source と runtime の比較

新しい fixture は固定本家 `packages/backend/src/env.ts` の全バイト列を保持する。既存の固定 `LogManager.ts` とともに import だけを除いて変換し、実 `env.ts` と `LogManager.write` を呼ぶ。構造化値の正規化は明示的な double、時計・process metadata は固定し、出力された level を比較する。4つの NODE_ENV、空・非空の MK 指定、全閾値、domain の有効化/無効化と verbose/quiet の優先順位を比較する。source full server の比較ではない。

実依存 process 試験は専用 PostgreSQL/Redis 上の通常 Supervisor・HTTP・worker と実 webhook HTTP 送信を使う。production の明示 error が verbose で debug になること、明示 off の維持、domain だけの再有効化、quiet と test-mode quiet、設定読込前の3入口の quiet を確認する。抑止中も job は completed となり、通常停止の exit 0 を確認する。既存配送の試行ログ・ログ閾値の回帰も実行する。

## 証跡と再現

[verification.json](verification.json) に入力 hash、コマンド・結果・保存ログを記録する。新しい環境比較は修正前 131 failed / 122 passed、修正後は253件成功。既存の診断テストが暗黙に test-mode の出力へ依存していた箇所は、明示的な test logger へ接続した。既存配送 process 試験は初回 1 件が1秒の shutdown fixture 期限を超えたため、試験の期限を5秒として再実行した。製品の停止契約は変更していない。pg の既存 query deprecation warning は成功結果と区別してログへ残す。

```sh
pnpm install --frozen-lockfile --filter backend-next...
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test
BACKEND_NEXT_TEST_DB_PORT=55588 BACKEND_NEXT_TEST_REDIS_PORT=56588 docker compose -p backend-next-logging-578-followup -f packages/backend-next/compose.test.yml up -d --wait postgres redis
BACKEND_NEXT_TEST_DB_PORT=55588 BACKEND_NEXT_TEST_REDIS_PORT=56588 pnpm --filter backend-next test:process test/processes/log-environment.test.ts test/processes/log-thresholds.test.ts test/processes/worker-logging.test.ts
node --test scripts/log-environment-contract.test.mjs scripts/log-thresholds-contract.test.mjs
node scripts/check-shipping.mjs --base 6a8fba2ff88d5d6c90109568f177d6db4a5aeec4
```

[predecessor.json](predecessor.json) は今回の既存ファイルの変更だけを正確なバイト列で復元する。過去の receipt・source fixture・件数・入力 hash を書き換えず、未知の追記は過去の検査で拒否する。

## 残責任

この追補は `config:logging` と `service:LogManager` の環境による出力選択だけを実装・比較する。全契約行を対応済みに昇格しない。pretty/json の選択、本家の API/client/chart/queue domain 分類、bootstrap・環境・マシン情報、未処理拒否/例外、長大値・循環値の正規化、期限付き flush は #578 に残る。既存の JSON 形式・秘密除去・生 Error message/stack を出さない診断方針を維持する。本家全 logging 契約、全初期機能や製品リリースの承認を意味しない。

CHANGELOG 候補: backend-next の通常ログで MK_VERBOSE・MK_QUIET と test-mode quiet を適用できるようにした。
