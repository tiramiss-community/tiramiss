# PR #709 レビュー追補

2026-12-04。対象は [CodeRabbit review 6188819240](https://github.com/tiramiss-community/tiramiss/pull/709#pullrequestreview-6188819240) の3件。基点は `ca37da7187c44ecf35615ebe65a919fcbbd62077`、Node `v24.17.0`。製品コードは変更せず、テスト2ファイルとREADMEの説明を補強した。

- 実Supervisor起動の試験は、`boot.*` にHTTP/workerの出力がないことを明示する。接続失敗した子の `startup.failed` が少なくとも1件あり、そのPIDが診断したSupervisorと異なることも検査する。単独HTTP/workerでは起動診断と起動失敗が同じrole/PIDから出ることを検査する。全子が個別に接続失敗へ達することやreadyを主張する試験ではない。
- 抑制時の試験はhostname/CPU/総メモリ/空きメモリの各spyを0回と検査する。verbose時の別試験ではthrowする各取得処理を1回ずつ呼び、属性が `[Unsupported]: property access failed` へ置換され、例外本文が出ず、後続のNode.js診断まで出ることを検査する。
- 本家と既存loggerに合わせ、非productionは既定debugでマシン情報が出る意図した仕様をREADMEへ明記する。productionは既定info、test/quietは抑制し、環境を問わずマシン情報だけを止める `logging.domains.core.boot.machine: off` の設定例を追加する。

| 結果 | 今回の測定 | 保存ログ |
| --- | --- | --- |
| PASS | 単体2files / 15tests（source比較を含む） | review-logs/unit.log |
| PASS | 通常Supervisor・単独HTTP/worker等のprocess1file / 8tests | review-logs/process.log |
| PASS | src/test型検査 `tsc6 -p tsconfig.test.json --noEmit` | review-logs/typecheck.log |
| PASS | 本sliceと既存loggingのroot契約19tests | review-logs/contracts.log |
| PASS | 変更テスト2ファイルの最終eslint・SPDX・locale safety | review-logs/shipping.log |
| SKIPPED | buildと広域単体・他process試験の再測定 | 製品コードと既存他試験は変更していない |

```sh
# packages/backend-next から、Node 24.17.0をPATH先頭に置いて実行
node_modules/.bin/vitest run --config vitest.config.ts test/unit/boot-diagnostics.test.ts test/unit/boot-diagnostics-source.test.ts
node_modules/.bin/vitest run --config vitest.process.config.ts test/processes/boot-diagnostics.test.ts
node_modules/.bin/tsc6 -p tsconfig.test.json --noEmit

# repo root
node --test scripts/boot-diagnostics-contract.test.mjs scripts/log-output-contract.test.mjs scripts/logging-values-contract.test.mjs scripts/logging-formats-contract.test.mjs scripts/worker-logging-contract.test.mjs scripts/log-thresholds-contract.test.mjs scripts/log-environment-contract.test.mjs
node scripts/check-shipping.mjs --base ca37da7187c44ecf35615ebe65a919fcbbd62077
```

shippingは初回と同じ一時wrapperでpnpmの `--config.verifyDepsBeforeRun=false` を指定し、依存の自動installを避けて実eslintを実行した。

今回の [review-inputs.json](review-inputs.json) と [review-logs](review-logs/) は新しい測定だけを記録する。元の `input-hashes.json`・`verification.md`・`logs/`・固定本家の観測・predecessorとdescriptorは初回receiptとして変更していない。初回の560件/26件を今回再測定した意味ではない。#578/#138/#135全体は未完了のまま維持する。
