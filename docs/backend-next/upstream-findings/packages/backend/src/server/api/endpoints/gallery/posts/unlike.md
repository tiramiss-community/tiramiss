### UF-038 同時の Gallery unlike は削除0件でもランキングと count を減らす

- 本家: 固定 `8e07cf085adf7009583d234a208e30436f020e26` の [gallery/posts/unlike.ts](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/server/api/endpoints/gallery/posts/unlike.ts#L62)。
- 内容: Like 行を取得後、ID で削除し、削除件数を確認せずランキングと likedCount を減算する。同じ行を読んだ2要求は削除件数0の側も減算へ進む。
- 実測: 専用 PG の検証用 transaction から SHARE table lock を保持し、両 DELETE の lock 待機を観測して解放した。literal source と新実装の listening HTTP の両方で削除件数 `[0,1]`・両要求成功・Like 行0件・count `1→-1`・最近の投稿の ranking score `1→-1`・後続 retry の NOT_LIKED を確認した。本家 full Nest HTTP ではなく、その他の競合は未測定。
- 新実装での扱い: #426 の本家互換として保持する。削除件数による後続の条件付けや修復契約は追加しない。固定上流で修正された場合に再評価する。[比較・再現手順](../../../../../../../../../../superpowers/compatibility/gallery-lists/README.md)。
- 本家への報告: 未報告。
