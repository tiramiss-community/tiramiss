# 連合インスタンス照会（#361）

`federation/instances`、`federation/show-instance`、`federation/stats`、`GET /api/v1/instance/peers` と、これらが使う Instance の応答変換を通常 HTTP に接続した。残る `federation/users`、`federation/followers`、`federation/following` は共通詳細表示 #297 と閲覧者本人の分岐 #338 を待つ。[先行条件と親課題への引き継ぎ](../../../backend-next/instance-read-361-readiness.md)

| 入口 | 比較した契約 |
| --- | --- |
| `instances` | 14 の sort、7 種の真偽 filter、組み合わせ、空の host 規則、limit・offset、null、大小文字と LIKE のリテラル扱い |
| `show-instance` | `toPuny` の大小文字・IDN、port・末尾ドット・空 host・欠損の 204、必須 host、不正入力 |
| `stats` | フォロワー数とフォロー数の上位、保存済み Following の remote host 総数との差、0 の下限、空データ |
| `peers` | 保存済み `suspensionState = 'none'` だけ。連合設定、host block、software 停止、不通状態と独立し、呼び出し前後で Instance 行が一致 |
| 応答変換 | 各列と日時、保存済み停止の優先、software 停止、親ドメインの block・silence と完全一致の media silence、moderator・管理者・root だけの `moderationNote` |

一覧 filter は block/silence の完全一致を使い、応答のフラグはそれぞれ host のサフィックスも照合する。`+pubSub` / `-pubSub` は本家の2回目の `orderBy` が決める `followersCount` の順序を維持する。[UF-042](../../../backend-next/upstream-findings/packages/backend/src/server/api/endpoints/federation/instances.md)

[固定本家の観測](observations.json) は `8e07cf085adf7009583d234a208e30436f020e26` の3入口の callback、パラメータ定義、peers の callback、Instance pack とそこで使う UtilityService のメソッドを抽出して生成した。比較用 PostgreSQL に本家 migration を適用して同じ fixture を入れ、両者が実際に SQL を発行する。TypeORM と Entity は backend-next の検証環境を使い、source 側の Meta と Role 判定はテストの固定値を渡す。69件の source 観測を保存し、通常 CI の実 HTTP テストが観測結果と照合する。実 HTTP の追加6件で実トークン、GET の query 変換と cache header、peers のメソッド・保存不変・DB 読取失敗時の private cache header、CORS preflight、空のテーブルを確認する。

本家全体の HTTP サーバー・認証・Redis は比較していない。一覧の同率行は隣接する同率グループ内だけを ID 順に正規化し、グループ間の順位と全行の応答を比較する。比較用の正規化が同率内の順序だけを無視することも確認した。本家 pack は DI Meta と Role の cache を参照する。新実装は既存 MetaCache と実行時の Role 認可材料を使うため、設定の直接変更から通知までの区間や Role キャッシュの失効時点で値が異なり得る。Role の評価と Meta 取得は返す行の集合につき一度行う。エラーの共通診断文字列は既存 HTTP 基盤に従う。

`Access-Control-Request-Method` を省いた不正な preflight は、本家 Fastify の strict preflight で 400、新実装の共通 Hono CORS で 204 になる。共通ヘッダの互換性は [#383](https://github.com/tiramiss-community/tiramiss/issues/383) で追う。

## 再実行

専用 PostgreSQL / Redis の準備は [backend-next の検証手順](../../../../packages/backend-next/README.md#検証) を参照。ポートは作業環境に合わせる。固定コミットの Git object があれば `BACKEND_NEXT_INSTANCE_SOURCE=check` で source を再実行して JSON と照合する。環境変数なしの場合はチェックイン済みの観測を使う。

```sh
BACKEND_NEXT_TEST_DB_PORT=55361 BACKEND_NEXT_TEST_REDIS_PORT=56361 BACKEND_NEXT_INSTANCE_SOURCE=check \
  pnpm --filter backend-next test:integration test/integration/instance-read.test.ts
```
