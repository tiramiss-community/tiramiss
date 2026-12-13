# UserSearchService

### UF-045 補完検索の応答順序が候補順位を失う

- 本家は [UserSearchService.ts:84](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/UserSearchService.ts#L84) と [UserEntityService.ts:674](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/entities/UserEntityService.ts#L674)。
- フォローと最終活動時刻の順位で候補を選んだ後、`packMany` が ID から利用者を再取得する。再取得に `ORDER BY` がなく、クライアントには選定順位と異なる順序で返る場合がある。
- 新実装でも順位による選定と再取得順を維持する。[固定本家と実 HTTP の比較](../../../../../../superpowers/compatibility/user-search/README.md)
- 本家への報告は未報告。

### UF-046 全文検索の名前と自己紹介の結果に重複がある

- 本家は [UserSearchService.ts:264](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/UserSearchService.ts#L264)。
- 名前検索が `limit` 未満のとき、自己紹介検索にも同じ `limit` と `offset` を使い、結果をそのまま連結する。名前と自己紹介の両方に一致した利用者が重複し、応答全体が `limit` を超える場合がある。
- 新実装でもページの境界と重複を維持する。[固定本家と実 HTTP の比較](../../../../../../superpowers/compatibility/user-search/README.md)
- 本家への報告は未報告。
