# ServerStatsService

### UF-022 計測 Promise の失敗が timer 呼出元で処理されない

- 本家: [`ServerStatsService.ts:45–72`](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/daemons/ServerStatsService.ts#L45)
- 内容: async tick の初回呼出と setInterval callback に rejection handler がなく、CPU/memory/network 等の取得が失敗すると tick の Promise が未処理 rejection になる。disk 取得だけは fs helper で0へ fallback する。
- 影響: 計測失敗が正常な daemon 診断へまとまらず、Node の未処理 rejection 方針によってはプロセスを終了させる。固定 source の静的確認であり、本家 full server で実 OS 障害を発生させた測定ではない。
- 新実装での扱い: 変えた。失敗を診断し、その回を履歴へ入れず、次の既存周期を維持する。double を使う取得失敗・回復・停止の試験と、実 OS の通常計測を分ける。[比較資料](../../../../../../superpowers/compatibility/server-stats/README.md)
- 本家への報告: 未報告
