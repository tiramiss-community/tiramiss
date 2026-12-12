# NoteDraftService.ts

### UF-039 下書き更新で投票・予約の有無と保存値がずれる

- 本家の下書き更新 endpoint は `hasPoll` を Service へ渡さず、投票と予約の時刻を省略すると `null` を渡す。予約フラグ自体は省略できる。 [update.ts](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/server/api/endpoints/notes/drafts/update.ts#L248)
- 予約済みの下書きで本文だけを更新すると、旧 job の取消後も予約フラグが立ったまま残り、予約件数の上限に数えられる。投票を後から追加または削除しようとしても、保存済みフラグのため応答の投票有無は変わらない。 [NoteDraftService.ts](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/NoteDraftService.ts#L109), [NoteDraftEntityService.ts](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/entities/NoteDraftEntityService.ts#L119)
- 新実装は固定本家の更新契約を継承し、保存値とキュー操作を比較した。 [#438 の比較記録](../../../../../../superpowers/compatibility/note-drafts/README.md)
- 本家への報告は未報告。
