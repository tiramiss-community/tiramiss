# CustomEmojiService.ts

### UF-040 不存在 ID を含む絵文字の一括編集は保存後に内部エラーを返す

- 属性の一括編集5種は、存在する絵文字の属性を保存して local キャッシュのリフレッシュを開始した後、イベントの整形へ要求時の ID をそのまま渡す。 [CustomEmojiService.ts](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/CustomEmojiService.ts#L215-L299)
- 整形は各 ID の行を要求し、不存在の行が一つでもあると失敗する。利用者には内部エラーが返り、存在していた絵文字の変更は残る。購読者には更新イベントが配信されない。 [EmojiEntityService.ts](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/entities/EmojiEntityService.ts#L50-L75)
- 新実装は同じ順に処理し、実 PostgreSQL と通常 HTTP・Redis・WebSocket で結果を比較した。 [#538 の比較記録](../../../../../../superpowers/compatibility/admin-emoji-bulk/README.md)
- 本家への報告は未報告。
