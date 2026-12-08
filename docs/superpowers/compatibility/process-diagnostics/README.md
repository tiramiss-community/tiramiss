# #578: 未処理rejection・例外の通常診断

基準fork `2f1097b58157207de6654c7662984707996da688`、固定本家 `8e07cf085adf7009583d234a208e30436f020e26`。Supervisorと共通HTTP/worker入口に、`process.unhandled_rejection` / `process.uncaught_exception` を通常loggerへ渡す処理を接続する。起動設定を読む前に登録し、そのloggerのconfigure後は設定された形式・level・domainを使う。loggerの失敗は新たな例外にしない。

本家 `boot/entry.ts` が起動前に呼ぶ実際の `boot/process-error-handler.ts` と同じく、quiet時はrejection listenerを付けず、exception listenerは常に付ける。quietは既存の `MK_QUIET` の非空値または `NODE_ENV=test` で判定し、出力抑制は共通loggerが行う。Nodeの既定unhandled-rejectionモードではquiet時のrejectionはuncaughtExceptionへ届く。process試験はこの既定モードを測定し、Nodeの全CLIモードは検証しない。

本家は両方をerror levelで記録した後に継続する。本実装も診断だけでは停止・再起動・終了コード変更を行わない。通常の起動失敗、子の予期しない終了、SIGTERM/SIGINT、IPC切断、停止期限とflushは既存の所有箇所が扱う。入口の処理完了時には今回登録したlistenerだけを解除する。CLI/migrationコマンドは対象外。

プロセス診断では、固定本家のdefaultLogRedactorと同じキー規則を、共通normalizerの既存規則に追加して適用する。区切り文字・大文字小文字の揺れを吸収し、入れ子の属性や配列でも対象のgetterを読まずにマーカーへ置き換える。通常loggerの他callerの既定規則は変更しない。

Error値は既存の共通sanitizerに渡すため、raw Errorのmessage/stackは出力せずname/codeと明示的なDiagnosticError詳細だけを残す。これは本家の全Error直列化との一致を主張しない既存方針であり、今回変更しない。JSONのevent/process/pid、prettyの見出しと追加属性、予約済み項目・秘密除去も既存loggerを使う。

## 固定sourceと実行範囲

[reference-process-errors.cjs](reference-process-errors.cjs) は固定Git blobの実関数をTypeScript変換して実行する。[source](source/process-error-handler.ts.txt) は同一blobのバイト複製、[source-observations.json](source-observations.json) はquiet有無とlogger失敗有無の4観測と、既存の固定LogNormalizerソースの実defaultLogRedactorによるキー120観測。EventEmitterとlogger doubleによる登録条件・イベント・level・元のerror値・logger失敗の吸収を新実装と照合する。本家full server/DBを起動した比較ではない。

新実装の単体試験は共通sanitizerと、既存listenerを保持する解除も確認する。実ビルドprocess試験は、共通runChild入口を軽量の起動/停止adapterで実行し、HTTP/workerの両roleで実際のPromise rejection・timer例外の診断、診断後の継続、起動中の診断、JSON/pretty・quiet/off、SIGTERMの正常終了と解除を検査する。DB/Redisへ接続する通常HTTP/workerのready後の業務処理は測定していない。

Supervisorは通常のbuilt入口を起動し、preloadで最初の診断後に二つの実障害を注入する。Supervisorが継続し、localhost port 1への子の接続失敗を既存startup.failedと終了コード1で報告することを確認する。専用DB/Redisサービスは起動しない。従来の形式設定・flush process試験も併せて実行する。

```sh
node docs/superpowers/compatibility/process-diagnostics/reference-process-errors.cjs /path/to/upstream-git
node docs/superpowers/compatibility/process-diagnostics/reference-process-errors.cjs --fixtures
pnpm --filter backend-next test test/unit/process-errors.test.ts test/unit/logger.test.ts test/unit/logging-values.test.ts test/unit/logging-values-source.test.ts test/unit/logging-format.test.ts test/unit/supervisor.test.ts test/unit/log-output.test.ts
pnpm --filter backend-next test:process test/processes/process-errors.test.ts test/processes/logging-format.test.ts test/processes/log-output.test.ts test/processes/logging-values.test.ts
node --test scripts/process-diagnostics-contract.test.mjs
```

[verification.json](verification.json)に固定入力と実測を記録する。過去のreceiptとログは書き換えず、変更した二つの入口の有限patchだけを[predecessor.json](predecessor.json)から復元して既存検査へ渡す。未知の変更は拒否する。

#578の未処理診断だけを扱う限定成果で、#578・親#138・全体#114をcloseしない。#135のlogging全体の契約行も対応済みへ昇格しない。API/client/chartログ、既定形式・process識別・Error表現等の残比較は各既存記録と#578で継続し、本番切替・製品releaseの承認を意味しない。

## 独立レビューの追補

起動中の二つの診断は、両イベントの存在を先に検査してからreadyより前であることを確かめる。新しいreceiptはlogger・normalizer・Supervisorの停止処理も固定入力へ結び、未知の変更を拒否する。初回receiptは[verification-r1.json](verification-r1.json)と元のログに保持し、review後は別名のログで再測定する。元の入力は[revision-review.json](revision-review.json)の正確な差分からだけ復元する。
