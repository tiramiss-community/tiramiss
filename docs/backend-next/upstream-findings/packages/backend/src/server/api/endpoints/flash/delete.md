# Flash 削除の本家実装

### UF-026 削除後の作者取得に失敗すると削除済みのままエラーになる

- 本家: 固定SHA `8e07cf085adf7009583d234a208e30436f020e26` の [flash/delete.ts 67–71行](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/server/api/endpoints/flash/delete.ts#L67)。
- 内容: Flash の物理削除を待った後、他者削除の場合は作者を `usersRepository.findOneByOrFail` で取得する。削除と取得は transaction に包まれていない。作者消失や読取エラーが起きると、この取得が失敗し、監査呼出しには到達しない。
- 影響: moderator の要求はエラーになるが、Flash は既に削除されている。クライアントからの再試行では未知 Flash となり、最初の削除を監査で確認することもできない。
- 新実装での扱い: 固定本家の順序と失敗後の状態を引き継ぐ。[比較資料](../../../../../../../../../superpowers/compatibility/flash/README.md)、固定 callback の `delete-fail-owner` 観測（[corpus](../../../../../../../../../superpowers/compatibility/flash/corpus.json) / [observations](../../../../../../../../../superpowers/compatibility/flash/observations.json)）、通常 HTTP/PG の `an owner lookup failure after moderator deletion returns an error without restoring the deleted Flash` テストで、削除済み・監査なしを確認する。非待機の監査自体の失敗を扱う UF-001 とは別の境界である。
- 本家への報告: 未報告。
