# ApiCallService

### UF-044 users/search の匿名呼び出しが 500 になる

- 本家は [ApiCallService.ts:452](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/server/api/ApiCallService.ts#L452) と [users/search.ts:15](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/server/api/endpoints/users/search.ts#L15)。
- `requireCredential: false` の入口で `requiredRolePolicy` が指定され、認証から受け取った匿名の `null` の ID を入力検証前に参照する。匿名クライアントは HTTP 500 を受け取る。
- 新実装でも応答を維持する。[固定本家と実 HTTP の比較](../../../../../../../superpowers/compatibility/user-search/README.md)
- 本家への報告は未報告。
