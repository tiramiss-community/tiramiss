# AbuseReportService

### UF-047 転送の保存後に配送依頼が失敗すると再操作を拒否する

- `forward` は actor 取得とキュー投入の前に転送済みを保存する。actor が取得できなければリクエストは 500 になり、Queue.add の Promise が失敗した場合は 204 と監査ログが残る。[固定本家の実装](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/AbuseReportService.ts#L125-L150)
- モデレーターが再操作しても、転送済みの通報として拒否される。Queue.add 自体が失敗した場合は worker が処理するジョブも残らない。
- 新実装は保存と応答の境界を維持し、キュー投入失敗を診断する。実 PostgreSQL と Redis の故障を注入して比較した。[#536 の比較](../../../../../../superpowers/compatibility/abuse-report-forward/README.md)
- 本家への報告は未実施。

### UF-048 同時に転送すると複数のジョブが生じ得る

- 転送済みの確認と更新は別々の操作であり、更新に転送前の状態条件がない。同時リクエストがともに転送前の行を読んだ場合、両方が別々の Flag を配送依頼できる。[固定本家の実装](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/AbuseReportService.ts#L125-L145)
- 実 PostgreSQL のロックで 2 件の更新を待たせ、固定本家と新実装で 204 の応答が 2 回、異なる Flag の配送ジョブと監査の記録が 2 件ずつ生じることを確認した。[#536 の比較](../../../../../../superpowers/compatibility/abuse-report-forward/README.md)
- 本家への報告は未実施。
