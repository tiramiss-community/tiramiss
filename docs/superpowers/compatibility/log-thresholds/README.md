# 通常プロセスの明示的なログ閾値（#578 の限定 slice）

固定本家 `misskey-dev/misskey@8e07cf085adf7009583d234a208e30436f020e26`、統合基準 `e31917bb57`。Refs #578。#631 の配送 worker 診断に、通常 Supervisor／HTTP／worker が読み取る `logging.level` と `logging.domains` を接続する。#578、親 #138、#135 全体の完了ではない。

```yaml
logging:
  level: warn
  domains:
    worker: info
    http: error
    supervisor: off
```

受け付ける閾値は `debug` / `info` / `warn` / `error` / `fatal` / `off`。現在の logger は debug/info/warn/error を出力し、fatal 閾値ではこれらをすべて抑止する。domain は最長の完全一致またはドットで区切った子孫一致を優先し、次に共通 level、未指定なら既存どおり production は info、それ以外は debug を使う。設定を呼び出し元が後から変更しても、適用済み閾値は変わらない。抑止した出力は付随する fields の正規化を実行しない。

ここで実際に使われる domain 名は backend-next の logger 名 `http` / `worker` / `supervisor`（単独 DB 操作の既定 logger は `database`）。本家の `api` / `client` / `chart` / `queue.deliver` 等への分類・全 consumer の移植を意味しない。HTTP／worker 内の共有処理も現在のプロセス名で判定する。本家と名前の異なる domain を同等なものとして扱わない。

既存 JSON 形式、`process` / `pid`、秘密キーの除去と生 Error message/stack を出さない診断方針は維持する。設定不正は接続前に `INVALID_CONFIG` と固定 field 名で拒否し、不正な値・domain 名を出力しない。設定読込前は既存 bootstrap logger の既定値で失敗を出力する。固定 `config.ts` が `logging` をそのまま渡すことと `LogManager` が optional property を読むことに合わせ、トップレベルの scalar/array に level/domains がない場合も既定値を維持する。

## 固定本家との比較

[test fixture](../../../../packages/backend-next/test/fixtures/log-thresholds/manifest.json) は本家 `LogManager.ts` 全体のバイト列と SHA-256 を固定する。[source helper](../../../../packages/backend-next/test/helpers/log-thresholds-source.ts) が import 以外をそのまま TypeScript 変換し、実際の `configure` / `getThreshold` を呼ぶ。時刻・backend・出力正規化は閾値判定で使用しない。`isVerbose` / `isQuiet` を明示的に false にするため、それらの移植や環境変数挙動を比較した結果ではない。

production/development/test、共通全閾値、domain の最長一致・ドット境界・off上書き、null/scalar/array、不正な level/domain を比較する。`NODE_ENV=test` の比較は `getThreshold` へ test を渡す判定比較であり、本家 `envOption` が test 時に quiet を有効にする起動経路を再現しない。通常プロセス試験は明示的に `NODE_ENV=production` を設定する。

## 実測と再現

[verification.json](verification.json) は今回の実装・test・fixture の入力 hash と実行ログを固定する。近傍単体 313 件、専用 PostgreSQL／Redis を使う process 6 件が成功。process は `off` でも通常 worker の clean job が完了すること、Supervisor と子2役が同じ設定を個別に読むこと、3つの入口が不正設定を安全な bootstrap 診断で拒否することを確認する。pg の既存 query deprecation warning は process 成功と区別してログに残す。

```sh
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/logger.test.ts test/unit/config.test.ts test/unit/log-thresholds-source.test.ts test/unit/supervisor.test.ts
BACKEND_NEXT_TEST_DB_PORT=55578 BACKEND_NEXT_TEST_REDIS_PORT=56578 docker compose -p backend-next-log-578 -f packages/backend-next/compose.test.yml up -d --wait postgres redis
BACKEND_NEXT_TEST_DB_PORT=55578 BACKEND_NEXT_TEST_REDIS_PORT=56578 pnpm --filter backend-next test:process test/processes/log-thresholds.test.ts
node --test scripts/log-thresholds-contract.test.mjs
```

[predecessor.json](predecessor.json) と既存 `parallel-inputs` registry は、今回変更した9つの既存ファイルの正確な差分だけを基準時点へ戻す。過去の receipt・件数・入力 hash は変更しない。未知のバイト列は既存検査へそのまま渡し、今回の入力・ログは別の検証で照合する。

## 残る #578

MK_VERBOSE／MK_QUIET（test 時の自動 quiet を含む）、pretty/json 選択、API/client/chart/queue の本家 domain 分類、bootstrap・環境・マシン情報、未処理拒否／例外、長大値・循環値の正規化、期限付き flush は今回の対象外。`config:logging` や logging service の対応表を完成へ昇格しない。source full server を起動した比較や全 logging 契約の互換性は主張しない。

CHANGELOG 候補: backend-next の通常プロセスで logging.level とプロセス名別の logging.domains を適用できるようにした。
