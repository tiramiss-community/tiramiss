# NotePiningService

### UF-041 同時追加が pin 上限を超え、解除配送が削除の完了より先に進む

- 本家は `8e07cf085adf7009583d234a208e30436f020e26` の [addPinned の件数判定と INSERT](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/NotePiningService.ts#L63-L78) と [removePinned の DELETE と配送](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/NotePiningService.ts#L103-L111)。
- 上限 1 のときも、二つの追加が同じ空の pin 集合を読んで両方保存され得る。DELETE の完了より先に Remove が配送され、解除応答に古い pin が含まれ得る。
- #410 でユーザー承認済みの方針に従い、同じユーザーの追加を直列化し、削除成功後に配送と応答の読取を行う。固定メソッドの再現、通常 HTTP と実 PostgreSQL の競合・削除失敗を比較した。[比較と承認範囲](../../../../../../superpowers/compatibility/user-pins/README.md)
- 本家への報告は未報告。
