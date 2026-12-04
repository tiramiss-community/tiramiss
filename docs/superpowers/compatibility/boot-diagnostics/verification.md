# 検証記録

2026-12-04。基点 `43876fca667d36f63141dbf706298338355447a7`、固定本家 `8e07cf085adf7009583d234a208e30436f020e26`、Node `v24.17.0`。対象・double・未検証範囲は [README](README.md) を参照する。#578/#138/#135 全体は未完了。

| 結果 | 検証 | 保存ログ |
| --- | --- | --- |
| PASS | backend-upstream build（tsc6＋tsc-alias）、backend-next build、src/test typecheck | logs/build.log、logs/build-types.log |
| PASS | 近傍単体8files / 560tests（新規14件、固定source5環境の比較を含む） | logs/unit.log |
| PASS | 実process3files / 26tests（bootstrap8、format6、stdout12） | logs/process.log |
| PASS | 本sliceと既存loggingのroot契約19tests | logs/contracts.log |
| PASS | 最終変更ファイルeslint、SPDX、locale safety | logs/shipping.log |
| SKIPPED | 実DB/Redisでreadyまで進める正常起動、本家full server起動 | 本sliceは接続前診断と実起動失敗まで。新しいDB処理はない |
| SKIPPED | 全体test、API型再生成、schema/migration検査 | 業務API・Entity・migrationの変更なし |

固定本家の source-observations.json は次のコマンドで取得し、同じスクリプトの `--fixtures` でGitなしに再現した。

```sh
node docs/superpowers/compatibility/boot-diagnostics/reference.cjs /home/osamu/develop/tiramiss
```

build/typecheck/testは各package rootで既存 `.bin/tsc6` / `.bin/tsc-alias` / `.bin/vitest` を直接実行した。pnpmの通常build/testと同じ設定・引数であり、旧backendはbuildしていない。単体とprocessのコマンドは以下のとおり。

```sh
node_modules/.bin/vitest run --config vitest.config.ts test/unit/boot-diagnostics.test.ts test/unit/boot-diagnostics-source.test.ts test/unit/logger.test.ts test/unit/log-environment.test.ts test/unit/log-thresholds-source.test.ts test/unit/logging-format.test.ts test/unit/logging-values.test.ts test/unit/supervisor.test.ts
node_modules/.bin/vitest run --config vitest.process.config.ts test/processes/boot-diagnostics.test.ts test/processes/logging-format.test.ts test/processes/log-output.test.ts
```

rootでは次を実行した。

```sh
node --test scripts/boot-diagnostics-contract.test.mjs scripts/log-output-contract.test.mjs scripts/logging-values-contract.test.mjs scripts/logging-formats-contract.test.mjs scripts/worker-logging-contract.test.mjs scripts/log-thresholds-contract.test.mjs scripts/log-environment-contract.test.mjs
node scripts/check-shipping.mjs --base 43876fca667d36f63141dbf706298338355447a7
```

最終shippingはpnpmへ `--config.verifyDepsBeforeRun=false` を付ける一時wrapperをPATH先頭に置いた。専用worktreeの既存依存を自動installで変更せずに、実際の `pnpm exec eslint --quiet` を実行するためであり、lintは省略していない。

初回のTDDは未実装moduleで失敗した（logs/red.log）。実装後のstdout近傍試験は、起動2行が加わったため4件が258行の期待値で失敗した（logs/output-before-adjustment.log）。期待値を260行へ変更し、JSON/prettyの双方で先頭のboot2件・process.ready・全256 index・最後のshutdown.completeを検査した。初回eslintのbrace-style等も修正した。

初期setupではpnpm管理store lockのsandbox拒否、古い共有backend-upstream build・不足依存link、repo rootからのprocess実行でbuild成果物を見つけられない失敗があった。またshippingの依存自動installがreversiを未buildのローカルworkspaceへ付け替えたため、一時的に既存format4件が失敗した。専用backend-upstream/reversi成果物と依存linkを用意し、自動installを止めた後に最終process26件が成功した。これらを製品の互換性成功へ数えていない。外部サービス・既存Compose・共有DB/Redisは利用していない。

独立レビュー指摘により、新しいprocess helperは `exit` ではなくstdioが閉じた `close` を待ち、JSON解析をPromise外のasync本体で行うよう修正した。最終26件はこの修正後の測定。

[input-hashes.json](input-hashes.json) はこの測定の製品・試験・比較入力を固定する。歴史的logging receiptは変更せず、新しいpredecessorだけを追加した。未知の差分を復元しないことは今回のroot契約で検査した。

CHANGELOG候補: backend-nextの起動時に環境・Node.jsと、debug設定時のマシン情報を一度だけ診断するようにしました。
