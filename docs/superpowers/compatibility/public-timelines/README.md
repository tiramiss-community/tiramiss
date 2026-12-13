# 公開タイムライン HTTP（#483）

通常 HTTP の POST `notes/local-timeline` と `notes/global-timeline` を [#185](https://github.com/tiramiss-community/tiramiss/issues/185) の公開タイムライン範囲に接続した。比較元は Misskey `8e07cf085adf7009583d234a208e30436f020e26`。実装とテストの固定入力は [evidence.json](evidence.json) を参照。

| 経路 | 候補と入口固有の条件 |
| --- | --- |
| LTL fanout | 添付用、通常＋全返信用、通常＋閲覧者宛て返信用、通常のみを選択する。重複を除き、欠落行・除外行を飛ばす。必要件数に応じて取得幅を変え、`allowPartial` は最初の空でないバッチで返す。 |
| LTL DB | fanout 無効、または有効時の設定付き fallback。ローカルの公開・非 channel を選び、既定は自己返信まで。DB 経由の `withRenotes=false` は本家と同じく pure Renote を残し、閲覧者の Renote mute は適用する。 |
| GTL DB | リモートを含む公開・非 channel を選択する。添付・本文・実 Poll 行を `withRenotes=false` の例外とする。返信と部分取得のパラメータは未定義で、余剰入力として扱う。 |
| ページ境界 | ID・日付は排他的。LTL は上下限ごとに ID を優先し、GTL はどちらかの ID があれば日付入力を無視する。since のみは昇順、上下限付きは降順。Redis の候補が空か、since が候補最古より前なら元の境界で fallback する。候補を最後まで走査した後の fallback は最後に走査した ID から始める。 |

認証済み閲覧者では、作者と返信先・Renote 先の user mute、相手からの block、インスタンス mute、Renote mute を比較した。引用元 Note の関連ユーザーも対象になる。blocked-host と凍結の検査は作者と直接参照された Note の作者まで。LTL fanout は保存された関連行でインスタンス／channel mute を判定し、channel mute キャッシュの期限切れ行も削除まで除外に使う。LTL の DB 直読と不足時 fallback は QueryService の非正規化列を参照し、現在有効な channel mute（無期限または期限が現在時刻より後）だけを適用する。GTL は muted channel の Renote を LTL と同様には除外しない。ゲストの UGC `all` / `local` / `none`、ロール拒否、無効な認証・パラメーターも確認した。

固定本家の endpoint class、`FanoutTimelineEndpointService`、`FanoutTimelineService`、`QueryService`、`ChannelMutingService` と補助関数を SHA-256 で照合した [fixture](../../../../packages/backend-next/test/fixtures/public-timelines/manifest.json) から実行する。固定側と新実装は同じ専用 PostgreSQL・分離した timeline Redis を使い、通常 HTTP から得た Note ID と順序を比較した。固定側は認証済み caller、安定した Meta、ID codec、cache accessor、Note pack の ID 射影、chart を明示的に接続する。`ChannelMutingService.list` と fanout 用の DB fetcher は固定コードを実行し、固定側 cache adapter は格納期間を模擬せず fetcher を直接呼ぶ。Nest/Fastify 全体や固定パッカーの JSON 全体は実行対象外。新実装の描画は既存 Note renderer と D7 の 64 階層・256 Note 上限を使う。公開タイムラインでは候補 Note ごとに上限を適用し、共通参照はページ内でまとめて取得する。100件すべてに異なる返信先と Renote 先があるページで、3経路の順序と新 HTTP のネストした参照を確認した。

Redis の型不一致では両側が失敗し、新 HTTP は `INTERNAL_ERROR` を返す。実装は Redis コマンドのエラーを伝播し、固定側の null 配列操作に由来するエラー文言とは異なる。エラー時に独自の DB 縮退は発生しない。投稿時の fanout 更新・channel mute の所有・WS は既存の担当に従う。auth 時に本家が非同期で記録する active-users chart の read は #200 の残件。設定・関係キャッシュの多重プロセスでの鮮度は今回の比較範囲外。

専用 Compose に PostgreSQL と Redis を起動して以下を実行する。並行作業時は PostgreSQL と Redis に専用 port を割り当てる。

```sh
pnpm --filter backend-next typecheck
pnpm --filter backend-next test test/unit/composition/http-app.test.ts test/unit/note/timeline-plan.test.ts test/unit/note/timeline-cache.test.ts test/unit/note/read-plan.test.ts
pnpm --filter backend-next test:integration test/integration/public-timelines.test.ts test/integration/note-timelines.test.ts
node scripts/check-shipping.mjs
```

実測は依存を含む build・型検査・shipping が PASS、近傍単体 4 ファイル52件が PASS、タイムライン結合 2 ファイル21件が PASS。新しい結合11件中で84件の成功時 ID 列を照合し、別にロール拒否2件・Redis 型不一致1件の失敗も比較した。既存 Note show・一覧・UserDetailed も含めた結合 5 ファイルは77件 PASS、任意の固定本家 notes 比較1件 SKIPPED。同じ checkout の固定 Git object を指定した別実行で notes 一覧16件が PASS。PG driver の既存 deprecation warning を観測。固定 source の空行を含むバイト列はそのまま記録した。
