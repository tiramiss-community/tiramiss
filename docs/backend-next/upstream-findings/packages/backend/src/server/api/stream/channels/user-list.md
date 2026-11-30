# user-list.ts

### UF-023 membershipのprojectionにwithRepliesが含まれない

- 本家: [`user-list.ts:75–89`](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/server/api/stream/channels/user-list.ts#L75)
- 内容: membershipのfindでuserIdだけをselectし、返却行のwithRepliesを読むため、保存済みのtrueもundefinedになる。
- 影響: リストで返信を含める設定を有効にしても、通常の第三者宛て返信はstreamに流れない。本人宛て・投稿者本人の返信などは別条件で通る。
- 新実装での扱い: #458で同じprojectionとfilterを引き継いだ。固定source比較と実PG/WSで保存済みtrueの挙動を確認する。[比較資料](../../../../../../../../../superpowers/compatibility/stream/selection/README.md)
- 本家への報告: 未報告
