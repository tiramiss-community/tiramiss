# ReversiService

### UF-029 マッチングの pipeline がコマンド拒否を結果配列から検出しない

- 本家: [固定8e07cf0の特定招待](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/ReversiService.ts#L139)と[ランダム待機](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/ReversiService.ts#L215)。
- 内容: `pipeline.exec()` の各コマンド結果を検査しない。RedisがZADDを拒否しても `exec()` 自体が結果配列へ解決すれば、呼出しは成功として終了する。
- 影響: 招待/待機項目が保存されないままAPIが204を返し、特定招待では `invited` 発行へ進む。実Redisの専用ACLでZADDのみを拒否し、固定本家methodと新実装の特定/ランダム両経路で204・未保存を比較した。読取前の接続切断は両系とも500になり、コマンド結果内の拒否とは区別する。
- 新実装での扱い: #471で同じ挙動を引き継いだ。[比較と再現](../../../../../../superpowers/compatibility/reversi-matchmaking/README.md)。互換移植の途中でコマンド拒否だけをHTTP失敗へ変える追加契約は導入していない。
- 本家への報告: 未報告。
