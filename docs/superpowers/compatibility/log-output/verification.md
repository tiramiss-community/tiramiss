# #578 stdout 終了待機の検証

測定日: 2026-12-04。worktree `/tmp/tiramiss-batch578b`、基点 `6a48ed83ff`。固定比較元は `misskey-dev/misskey@8e07cf085adf7009583d234a208e30436f020e26`。本家の固定SHA・機械同期manifestは更新していない。実装・試験とmanifestの hash は [inputs.sha256](inputs.sha256) に記録する。最終検証後のテスト変更は ESLint による改行整形だけ。

実行環境は Linux、Node.js v24.17.0、pnpm 12.9.1。専用 worktree へ `pnpm install --frozen-lockfile --ignore-scripts --filter backend-next...` を実行した。共有 node_modules symlink は使わず、同worktreeの `pnpm rebuild re2` で Node 24 用 native artifact を取得した。再現時はリポジトリの対応 Node と pnpm を PATH へ設定する。

| 検証 | コマンド（repo root） | 結果 |
| --- | --- | --- |
| 依存順 build | `pnpm --filter backend-next... build` | PASS。ログ `logs/build.txt`、最終runtimeの再buildは `logs/build-final.txt` |
| 型検査 | `pnpm --filter backend-next... typecheck` | PASS。`logs/typecheck.txt` |
| 近傍単体・固定source | `pnpm --filter backend-next test test/unit/log-output.test.ts test/unit/log-output-source.test.ts test/unit/supervisor.test.ts test/unit/logger.test.ts test/unit/logging-values.test.ts` | PASS、39件 / 5 files。`logs/unit.txt` |
| 実pipe・通常形式 | `pnpm --filter backend-next test:process test/processes/log-output.test.ts test/processes/logging-format.test.ts` | PASS、18件 / 2 files。`logs/process.txt` |
| 近傍の歴史receipt契約 | `node --test scripts/log-output-contract.test.mjs scripts/logging-formats-contract.test.mjs scripts/log-thresholds-contract.test.mjs scripts/meta-initialization-history-contract.test.mjs` | PASS、11件。`logs/root-contracts-final.txt` |
| 最終lint/SPDX/locale | `node scripts/check-shipping.mjs --base 6a48ed83ff` | PASS。`logs/shipping.txt` |

## 観測の対応

- 新実装の単体は遅延した write の完了、永久停止の期限、write error、close、既に閉じた出力先、listener解放を検証する。Supervisor は子の停止後だけ最終ログを待ち、資源停止に使った時間を予算から引き、二重signalでもflushを1回だけ実行する。失敗しても再度ログしない。
- 固定source3件は抜粋した実コードの実行2件とそのhash照合1件。LogManagerの最初のPromise共有とflush→close、bootの二重signalと10秒の上限を実行する。新実装が固定本家の全ログと一致するという試験ではない。組込console backendにflush自体がない制約はREADMEに記載する。
- 新process12件は HTTP/worker 各 JSON/pretty の遅延 reader 4件、HTTP/worker/Supervisor/設定後起動異常各 JSON/pretty の永久停止 reader 8件。成功4件は全258行と最終marker、停止8件はsignalによるkillではないコード1終了を確認する。HTTP/workerおよびpidFile失敗は250ms設定に対し1.5秒以内、通常Supervisorは子の初期化も含め5秒以内を検査する。外側の15秒guardが作動すれば失敗する。
- 既存形式process6件は通常Supervisorと通常HTTP/workerを未使用localhost port 1へ接続し、JSON/pretty、時刻、quiet、設定不正のbootstrap診断を確認する。実DB/Redisやready後の業務処理は使わない。

## 初回失敗と限界

- `logs/process-initial-missing-re2.txt`: process16件のうち既存形式4件が失敗、新pipe10件と形式2件は成功。`re2.node` が隔離環境に存在せず、子が通常のstartup診断より前に終了した。専用worktreeでnative artifactを取得した後、`logs/process-before-bootstrap-fix.txt` の16件、最終 `logs/process.txt` の18件が成功した。
- `logs/shipping-initial-style.txt`: 新テストのbrace改行20箇所がlint失敗。対象4テストだけ `eslint --fix --quiet` で整形し、最終shippingは成功。SPDX/localeは初回も成功した。
- 既存receiptとの初回root比較では10失敗/5成功（`logs/root-contracts-before-predecessor.txt`）。今回の4ファイルの有限差分を既存のexact projectionへ登録し、関連する11契約が成功した。`logs/root-contracts.txt` に残る任意の `meta-initialization-proof.test.mjs` の1失敗/4成功はBASELINE: 未変更のmeta-cache.tsを古いreceiptのhashへ直接比較する試験で、基点の同ファイルもhash `06e824f2166011bb9be9402aa2a01da3472c1ea51c9f34856f11a17ff1f3c1b6`、期待値は `a1ed13fbdbec2ec9e12f4517be8ee337d921d8de50bf85b62c638e7ccc73ea04`。CI対象の `*-contract*.test.mjs` とは別の旧試験であり、本変更では更新していない。
- 実DB/Redisによる業務停止、CLI/migration、期限を使い切った最後のログ、本家full serverは本測定の対象外。#578/#138/#114全体や製品リリースを完了としない。未処理拒否/例外、bootstrap環境/マシン、API/client/chart等は#578に残る。
