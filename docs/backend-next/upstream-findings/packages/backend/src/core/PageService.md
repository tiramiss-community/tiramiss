# core/PageService.ts

[索引へ戻る](../../../../README.md)

### UF-002 ページ削除がロールバックしても削除ログが残る

- 本家: [`PageService.ts:163`](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/PageService.ts#L163) の `db.transaction` の中で、[`:179`](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/PageService.ts#L179) の削除の後、[`:183`](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/PageService.ts#L183) で `deletePage` のログを書き、[`:193`](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/PageService.ts#L193) で参照ノートの `pageCount` を減らす。
- 内容: ログはトランザクションの `EntityManager` ではなく、`ModerationLogService` の Repository（別の接続）で自動コミットされる。しかも待たない。その後の `decrement` やコミットが失敗するとページの削除は取り消されるが、削除ログは残る。
- 影響: 実際には削除されていないページについて、「モデレーターが削除した」という記録が残る。
- 新実装での扱い: [#340](https://github.com/tiramiss-community/tiramiss/issues/340) で監査に削除トランザクションの manager を渡した。件数更新または監査挿入の失敗で Page・件数・削除ログをまとめて取り消す。[固定本家と実 PostgreSQL の比較](../../../../../../superpowers/compatibility/page-write/README.md)。
- 本家への報告: 未報告

### UF-043 作成と更新が競合するとノート参照件数がずれる

- 本家の `insertOne` は Page を保存した後に行を再取得し、`PageService.create` はその時点の `content` を基に件数を加算する。 [insertOne](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/models/_.ts#L93-L97) · [PageService.create](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/PageService.ts#L72-L94)
- 保存と再取得の間に別リクエストが参照を Note A から B に更新すると、更新は A を減算し B を加算する。続く作成は再取得した参照 B を再び加算する。単一 primary の PostgreSQL を使った比較で、初期値 A=3、B=1 から A=2、B=3 になることを確認した。作成に伴う正味の増分は B の1件なので、期待される最終値は A=3、B=2。 [固定本家の観測結果](../../../../../../superpowers/compatibility/page-write/observations.json)
- 新実装での扱いは [#340 の比較記録](../../../../../../superpowers/compatibility/page-write/README.md) を参照。
- 本家への報告は未報告。
