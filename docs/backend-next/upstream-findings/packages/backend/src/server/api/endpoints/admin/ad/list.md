### UF-020 非掲載広告の未来開始条件が一覧カーソル範囲を越える

- 本家: [`admin/ad/list.ts:57`](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/server/api/endpoints/admin/ad/list.ts#L57)。
- 内容: `publishing:false` の `OR startsAt > now` が pagination 条件の外側へ適用される。
- 影響: 管理一覧の since/until 範囲外でも未来開始の広告が返り、ページ間で再出現し得る。
- 新実装での扱い: #540 で同じ挙動を引き継いだ。実 PostgreSQL 上で範囲外の未来開始行を含む literal QueryService/callback 比較を行う。[比較範囲](../../../../../../../../../../superpowers/compatibility/ad-admin/README.md)。
- 本家への報告: 未報告。
