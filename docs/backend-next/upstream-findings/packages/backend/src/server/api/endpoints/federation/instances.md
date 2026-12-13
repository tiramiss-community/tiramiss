# `federation/instances`

### UF-042 pubSub の並び替えで followingCount が上書きされる

- 本家の `+pubSub` と `-pubSub` は `orderBy` を続けて呼ぶ。後の `followersCount` が最初の `followingCount` を置き換える。[固定ソース](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/server/api/endpoints/federation/instances.ts#L83-L84)
- `+pubSub` と `-pubSub` はそれぞれ `+followers` と `-followers` と同じ基準で一覧を並べる。followingCount と followersCount の順位が逆の行でも followersCount が順位を決める。
- #361 の新実装は現行の順序を引き継ぐ。固定 callback を実 PostgreSQL に対して実行し、同じ fixture の通常 HTTP 応答と比較した。[比較記録](../../../../../../../../../superpowers/compatibility/instance-read/README.md)
- 本家への報告は未実施。
