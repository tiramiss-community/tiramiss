### UF-021 広告の開始・終了時刻 0 を更新できず空更新が内部エラーになる

- 本家: [`admin/ad/update.ts:67–68`](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/server/api/endpoints/admin/ad/update.ts#L67)。
- 内容: 時刻の真偽値で変換するため epoch 0 は undefined となる。ID のみ・時刻 0 のみの更新は TypeORM の空 SET エラーになる。
- 影響: 作成で許される epoch 0 に更新できず、妥当な ID の no-op 更新も HTTP 500 となる。
- 新実装での扱い: #540 で同じ挙動を引き継いだ。実 PostgreSQL と literal callback を比較し、保存行と監査ログが変化しないことを確認する。
- 本家への報告: 未報告。
