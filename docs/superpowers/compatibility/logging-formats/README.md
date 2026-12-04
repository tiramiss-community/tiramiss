# #578 の明示的な通常ログ形式

基準 develop `599afd50bf`、固定本家 `8e07cf085adf7009583d234a208e30436f020e26`。既存の level/domain/quiet/verbose と worker ログの後続として、明示的な `logging.format` の選択だけを追加する。#578・親 #138 と #135 の logging 全体は未完了のまま維持する。

通常の設定ファイルで `logging: { format: pretty }` または `logging: { format: json }` を指定する。Supervisor と各 HTTP/worker の logger は、既存の設定読込・configure 経路で同じ形式を選ぶ。形式の省略・null は既存の JSON 既定を維持する。不正値は起動時に `INVALID_CONFIG` / `logging.format` として拒否し、入力値を診断へ写さない。

pretty は `INFO 1234\t[http]\tprocess.ready` の形で level、PID、process 種別、event を表示する。debug/warn/error のラベルは固定本家の `VERB` / `WARN` / `ERR ` に合わせる。追加項目は共通 sanitizer を通した JSON として末尾へ付ける。`MK_WITH_LOG_TIME` が空でない場合はローカル時刻 `HH:mm:ss` を付ける（文字列 `0` も有効）。JSON は同設定にかかわらず ISO timestamp を保持する。event/process の改行もエスケープし、1件を1物理行に保つ。出力先が pipe の production 起動でも明示形式は有効で、TTY への自動切替は行わない。新実装は ANSI 色を付けない。

固定本家の `logging-runtime.ts` は format の省略時に pretty を選ぶ。Dockerfile は `NODE_ENV=production` を設定するが format を上書きせず、形式選択自体に TTY 判定はない。pretty の色は chalk が担当する。この slice は色を付けないラベルを比較し、TTY の色表現は比較していない。

## 固定 source と検証範囲

[reference-formats.cjs](reference-formats.cjs) は固定コミットから読み出した実メソッドを TypeScript 変換して実行し、[source-observations.json](source-observations.json) に形式選択9件、pretty 8件、JSON 1件と source hash を保存する。[source](source/) は同じ Git blob のバイト複製で、CI は `--fixtures` で同一結果を再現する。LogManager、色、時刻整形、環境は明示 double であり、本家 full server や Docker 起動を測定したものではない。

単体試験は形式設定・ラベル・時刻・秘密除去・予約済み識別項目・改行・quiet・既存 logger の形式変更を検証する。process 試験は実際の `built/entrypoints/supervisor.js` と HTTP/worker を起動し、未使用の localhost port 1 への接続失敗を使って、JSON/pretty の設定適用、production pipe、時刻、quiet、入力異常時の JSON bootstrap 診断を確認する。DB/Redis サービスは起動せず、ready 以降の業務出力・終了時 flush はこの測定に含めない。[verification.json](verification.json) にコマンド・測定入力・ログを記録する。

```sh
TZ=UTC node docs/superpowers/compatibility/logging-formats/reference-formats.cjs /path/to/upstream-git
TZ=UTC node docs/superpowers/compatibility/logging-formats/reference-formats.cjs --fixtures
pnpm --filter backend-next test test/unit/logging-format.test.ts test/unit/logging-format-source.test.ts test/unit/logger.test.ts test/unit/config.test.ts
pnpm --filter backend-next test:process test/processes/logging-format.test.ts
node --test scripts/logging-formats-contract.test.mjs scripts/worker-logging-contract.test.mjs scripts/log-thresholds-contract.test.mjs scripts/log-environment-contract.test.mjs
```

## 残る差と責任

省略時の JSON 既定、本家 `isPrimary` / `workerId` と新実装 process/PID の違い、JSON の既存 event/process/pid と本家 message/loggerName/processId の項目差、pretty の追加項目 JSON と本家 console の object 表現・色・旧API success/fatal 表示は、ここで本家同等と扱わない。共通 sanitizer による秘密除去と raw Error message/stack を出さない既存方針を維持する。

bootstrap の環境/マシン情報、未処理拒否/例外、API/client/chart 設定、長大値・循環値、期限付き flush、既定形式の判断と上記識別項目の残比較は #578 に残る。#135 の契約行は昇格させず、#578 を close しない。歴史的 worker/threshold/environment の receipt は更新せず、今回の2既存入力だけの有限 patch で元の bytes を復元して既存検査へ渡す。
