# 起動時の環境・マシン診断（#578 の限定 slice）

Refs #578 / #138 / #135。fork基点は `43876fca667d36f63141dbf706298338355447a7`（PR #707後）、固定本家は `misskey-dev/misskey@8e07cf085adf7009583d234a208e30436f020e26`。通常起動へ環境・マシン情報・Node.js versionの診断を接続する。#578全体・親の完了やlogging契約行の対応済みへの昇格は含まない。

固定本家の `boot/master.ts` は設定読込・logging適用後に `showEnvironment()` → `showMachineInfo()` → `showNodejsVersion()` をprimaryだけで呼ぶ。環境はinfo、production以外で警告2件、hostname・platform/arch・CPU数と総/空きメモリ（GiB、小数1桁）はdebug、Node versionはinfo。本家はNODE_ENV未設定と空文字を区別する。

新実装は `platform/boot-diagnostics.ts` をSupervisorの設定適用後・pidFile書込前に呼ぶ。Supervisorがforkする子には `--supervised` を渡して重複を避ける。単独HTTP/workerは自身が外部管理される起動単位なので一度診断する。IPC接続を持つ外部管理プロセスでも診断が消えないよう、IPCの有無では判定しない。CLI・migration・check入口には追加しない。

本家と同じ `core.boot.env` / `core.boot.machine` / `core.boot.nodejs` domainで閾値を選び、既存 `process` / `pid` は実際のSupervisor/HTTP/workerを維持する。JSON/pretty・quiet/test・verbose・production・off・長大値/秘密除去は共通loggerを使う。全環境変数・設定・認証情報を列挙せず、NODE_ENVと固定されたOS情報だけを記録する。機械情報の取得はdebug出力時まで遅らせる。

非production（NODE_ENV未設定・空文字・development等）の既定閾値は、本家に合わせてdebugである。そのためMK_VERBOSE未指定でもhostname・platform・CPU数・メモリ量が記録される意図した動作。productionの既定閾値はinfoなのでマシン情報を出さない。testとMK_QUIETは全診断を抑制する。環境にかかわらずマシン情報だけを抑制するには次を指定する。このdomainのoffはMK_VERBOSEでも維持される。

```yaml
logging:
  domains:
    core.boot.machine: off
```

本家の文面は構造化eventと属性へ変換する。`boot.environment` の `environment: null` が未設定、空文字は空文字のまま。2警告は `boot.environment.not_production` と `boot.environment.production_warning`。マシン情報は `boot.machine.hostname/platform/resources`、Node versionは `boot.nodejs`。`core.boot.machine: off` はverboseでも出力しない。既存process domainと同様、core.boot階層は他domainから独立して閾値を選ぶ。

`source/` は固定本家の変更しないファイル全体。`reference.cjs` はTypeScript ASTから3つの関数を抜き出し、明示したlogger・OS・process doubleで実行する。保存した5環境の観測と新実装の事実・レベル・domainを比較する。既存の閾値試験が本家LogManagerのフィルタを別に検証する。これは本家full server/DBでの起動比較ではない。

実process試験は通常Supervisor（HTTP×1、worker×2）と単独HTTP/workerを、専用設定の未使用port 1へ接続して起動失敗させる。失敗前の診断が一度だけ出ること、domain/pretty/quiet/test、設定不正時に追加診断を出さないことと秘密値の非出力を検証する。ready後の業務処理や依存先成功起動はこの測定に含まない。

[検証結果](verification.md)。既存receiptは書き換えず、既存5ファイルの今回の正確な差分を `predecessor.json` と `scripts/compatibility-inputs/boot-diagnostics.json` へ登録する。未知の追加変更は復元しない。先行stdout待機のcontractも既存投影を通して歴史的入力を検査する。

本家greet（welcome/version/ロゴ/寄付案内）、config成功・初期化/modeの案内、未処理拒否/例外、API/client/chart domainやlogging全体の残比較は#578に残る。既存JSON既定/無色pretty/process識別の差異・既存担当・正式な対応順は変更しない。

PR #709のレビュー対応による試験補強と新測定は [review-followup.md](review-followup.md) に分ける。上記の初回receiptと保存ログは当時の測定のまま保持する。
