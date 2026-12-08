# antennas/create

### UF-033 同時作成の件数確認と保存が直列化されない

- 本家: [固定8e07cf0のcount・Role上限確認](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/server/api/endpoints/antennas/create.ts#L105)と、その後のinsertOne。
- 内容: 利用者のアンテナ数を数え、Role上限を取得してから別の操作で保存する。同じ利用者による複数の作成を直列化するロック・transactionはない。
- 影響: 並行した作成が同じ残枠を確認できるため、両方が保存される可能性がある。これは固定sourceの読解による指摘であり、今回の比較は同時実行の実測を含まない。
- 新実装での扱い: #314で同じ順序を引き継いだ。[範囲・既知の本家動作](../../../../../../../../../superpowers/compatibility/antenna-management/README.md)。追加の利用者ロックや強い件数保証は導入しない。
- 本家への報告: 未報告。
