# Page like の本家実装

### UF-024 Like行の保存後に独立した件数更新が失敗し得る

- 本家: 固定SHA `8e07cf085adf7009583d234a208e30436f020e26` の [pages/like.ts](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/server/api/endpoints/pages/like.ts#L90) と [pages/unlike.ts](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/server/api/endpoints/pages/unlike.ts#L78)。
- 内容: Like行のinsert/deleteを待った後、別のincrement/decrementを待たずに成功を返す。件数更新が失敗すると行の変更だけが確定し、件数が一致しない。更新Promiseにrejection handlerもない。
- 影響: `likedCount`・featured順位が実際のLike行数からずれ、失敗が未処理rejectionになる。同じユーザーの並行likeは、事前exists確認の後に一意制約で片方だけが失敗する。並行unlikeでは、両要求が同じ行を取得すると削除0件の側も成功し件数を減算するため、Like行0件に対して件数-1になり得る。固定本家実コードを実PGで同時実行して確認した。
- 新実装での扱い: 行保存と件数更新の順序、非待機HTTP成功、count失敗後の保存結果、同時likeの一意制約エラーを引き継ぐ。非待機更新の失敗は診断し、HTTP終了時に開始済み処理を待つ。[実PG/HTTPの比較資料](../../../../../../../../../superpowers/compatibility/page-likes/README.md)に範囲と差異を記録する。
- 本家への報告: 未報告。
