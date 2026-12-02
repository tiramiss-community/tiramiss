### UF-028 同時の Play unlike が同じ Like 行の削除後に二重減算する

- 本家: 固定SHA `8e07cf085adf7009583d234a208e30436f020e26` の [`flash/unlike.ts:59–71`](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/server/api/endpoints/flash/unlike.ts#L59)。
- 内容: Like 行を取得した後、ID での削除を待ち、削除件数を確認せず非待機の decrement を開始する。2要求が同じ行を読み終えていれば、削除0件となる側も成功して count を減らす。
- 影響: 初期 Like 行1件 / `likedCount:1` に対し、同じユーザーから2件の unlike が重なると Like 行0件 / `likedCount:-1` になり得る。両要求は成功し、その後の再操作だけが `NOT_LIKED` となる。
- 実測: 固定本家の literal callback を実 TypeORM / PostgreSQL へ接続し、検証専用 transaction の `SHARE` table lock で両 DELETE の待機を観測してから解放した。実削除件数は `[0,1]`、両 callback は成功し count は -1。新実装の通常 listening HTTP でも同じ境界で両要求が204、保存結果と再操作エラーが一致した。測定側は本家が非待機で開始した decrement の完了だけを別に待つ。本家 full Nest HTTP の測定ではない。
- 新実装での扱い: #424 は本家相当の結果を維持し、この確認のために runtime へロック・原子的 count 更新・削除件数による条件分岐を追加しない。count 更新の失敗診断と終了時 drain は既存の運用差異のまま。[比較・再現手順](../../../../../../../../../superpowers/compatibility/flash-lists/README.md)。上流で修正された際に再評価する。
- 本家への報告: 未報告。
