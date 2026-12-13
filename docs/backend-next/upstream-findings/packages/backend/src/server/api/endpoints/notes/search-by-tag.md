# notes/search-by-tag

### UF-049 複合タグ検索で最後のタグだけが照合される

- 固定本家のタグ条件では、各タグに共通の名前を使い、TypeORM のパラメーターが最後に渡した値で上書きされる。[search-by-tag.ts:114](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/server/api/endpoints/notes/search-by-tag.ts#L114)
- 複数タグを指定した利用者に、AND グループの一部しか持たない投稿が返り、別の OR グループを満たす投稿が落ちる。固定本家と実 PostgreSQL で再現した。
- ユーザー承認により、新実装は各 AND グループを固有のパラメーターにバインドし、全グループを OR で評価する。[固定本家と実 HTTP の比較](../../../../../../../../../superpowers/compatibility/note-search-sql/README.md#承認済みのタグ複合クエリの差異)
- 本家への報告は未報告。
