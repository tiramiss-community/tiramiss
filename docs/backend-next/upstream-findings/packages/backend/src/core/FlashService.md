### UF-027 Play 複数語検索の SQL パラメーターが最後の語で上書きされる

- 本家: [`FlashService.ts:57–62 / 75–80`](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/FlashService.ts#L57)。
- 内容: `search` と `myLikes` は空白で分割した語ごとに AND の Brackets を追加するが、すべてに同じ名前 `:search` を使う。TypeORM の QueryBuilder では最後の `search` 値がすべての条件へ束縛される。
- 影響: `absent Beta` は `absent` を含まない Beta の Play も返す。見かけの AND 条件では先頭の語を絞り込めず、語の順序で結果が変わる。LIKE の `%` / `_` / `\` はエスケープされる。
- 新実装での扱い: #424 で固定版の挙動を引き継いだ。独立した固定ソースの literal methods と実 PostgreSQL の QueryBuilder による `absent Beta` / `Alpha absent` を、通常 HTTP の新実装と比較した。[比較・再現手順](../../../../../../superpowers/compatibility/flash-lists/README.md)。将来の上流修正に追従する際に再評価する。
- 本家への報告: 未報告。
