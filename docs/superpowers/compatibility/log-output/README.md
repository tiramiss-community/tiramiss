# 通常ログの終了時 stdout 待機（#578 の限定 slice）

Refs #578 / #138 / #135。fork の基点は `6a48ed83ff`、固定本家は `misskey-dev/misskey@8e07cf085adf7009583d234a208e30436f020e26`。既存の閾値・環境・形式・値正規化と配送ログ（PR #631/#685/#687/#689/#693）は維持する。#578 全体や logging の契約行を対応済みへ昇格しない。

## 固定本家との対応

- [LogManager.ts:288](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/logging/LogManager.ts#L288): `shutdown()` は最初の Promise を共有し、backend の flush 完了後、失敗時も close を呼ぶ。
- [shutdown-handler.ts](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/boot/shutdown-handler.ts): boot が終了タスクを直列実行する。同時 signal で再実行せず、全体10秒を超えれば終了する。
- 固定本家の [JsonConsoleBackend.ts](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/logging/JsonConsoleBackend.ts) / [PrettyConsoleBackend.ts](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/logging/PrettyConsoleBackend.ts) には stdout 完了を待つ flush の実装がない。今回の stdout barrier は、新実装の出力先と既存の期限付き資源停止へ flush 契約を接続するもの。本家の console 出力が pipe へ配信済みであると証明するものではない。

`shutdown-handler.ts.txt` は固定本家ファイル全体、`LogManager-shutdown.ts.txt` は同ファイル288–301行の変更しない抜粋。source 単体試験で実際の TypeScript を変換・実行し、Promise の共有、flush→close、二重 signal、10秒の打ち切りを観測する。fixture の SHA-256 も検査する。本家サーバー全体や実 DB を起動した比較ではない。

## 新実装の動作

- `platform/log-output.ts` は stdout へ空の write を追加し、その callback により先行 write の完了を待つ。ログを追加したり stdout を close したりしない。
- HTTP/worker は `runChild` の資源停止後に待機する。既存の強制終了 timer を維持するので、flush のために `shutdownTimeoutMs` を延ばさない。flush に失敗すれば再出力せず、コード1で明示終了する。
- Supervisor は子の終了後、`supervisor.stopped` を含む stdout を待つ。最初の停止時点を単調時計で記録し、同じ `shutdownTimeoutMs` の残時間だけを使う。signal の再送は期限を更新しない。
- Supervisor の設定読込前の異常は既存 child と同じ既定30秒、設定読込後の起動異常（pidFile 書込失敗など）は設定された `shutdownTimeoutMs` を使う。非0終了では明示 exit により未完了の stdout handle を残さず、成功時は自然終了を維持する。
- Error/close/例外/期限切れは false として終了側へ渡す。flush の失敗を同じ出力先へ再度ログするループを作らない。

既存の歴史的receiptは書き換えない。`predecessor.json` と `scripts/compatibility-inputs/log-output.json` は、今回変更した既存4ファイルの正確な差分だけを元のbytesへ戻す既存の仕組みに登録する。未知の追加差分は復元しないことを `scripts/log-output-contract.test.mjs` で検査する。

## 検証と限界

[検証結果](verification.md) と [保存ログ](logs/) を参照。

実 pipe 試験では、HTTP/worker の通常 `runChild` へ fixture の停止処理を渡し、2MiBを超える JSON/pretty の全258行を読み取り再開後に受信する。pipe を永久に読まないケースでは HTTP/worker が250msの停止期限でコード1へ到達する。Supervisor は通常 entrypoint と通常 HTTP/worker を起動し、専用設定の未使用 port 1 への接続失敗から停止する。別ケースでは既存ディレクトリを pidFile に指定し、設定後の起動異常も250msで打ち切る。stderr は読み続ける。実 DB/Redis サービスやユーザー用 Compose は使わない。

stdout callback は Node の書き込み完了の境界であり、外部収集基盤での永続化を保証しない。期限を使い切った強制終了や、起動 timeout の直後に追加される最終ログの配信までは保証しない。CLI・migration入口のflush、bootstrapの環境/マシン情報、未処理拒否/例外、API/client/chart domain 等は #578 の残作業。固定本家の全 logging 互換や製品リリースを主張しない。
