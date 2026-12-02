# 選定された停止下保守の判定（#133）

2026-12-02、[#133](https://github.com/tiramiss-community/tiramiss/issues/133) の「対象なしの場合は比較表と既存担当への対応を成果物とする」条件に従い、**追加の専用再構築対象はない**と確定する。[#132 の正本・保守範囲](data-authority.md)を採用した [PR #611](https://github.com/tiramiss-community/tiramiss/pull/611) は merge `7f64bd8f5996791f9cfe47b9aec124a988c3182d`、#132 は CLOSED。#133 の本文・コメント、親 #131、全体 #114 と `backlog.json` の `currentCorrections` に、この選定を変更する指示はなかった。

判断基準は [GOALS](GOALS.md) → [ROADMAP](ROADMAP.md)。今回の照合基点は `161e8bb8f7`、固定本家は `packages/backend-upstream/upstream-sync.json` の `8e07cf085adf7009583d234a208e30436f020e26`。元の2026-11-14バックログの waiting は #132 の未確定を表す当時の記録であり、現在の選定は本判定を参照する。

## 有限の候補と既存担当

#132 の「#133 への対応表と停止条件」の全5候補を照合した。追加対象がないため、本 Issue で実装するコマンド・保存処理・DB/Redis/検索 fixture はない。

| 候補 | 固定本家と #132 の根拠 | 継続する担当 / 判定 |
| --- | --- | --- |
| chart resync | `ResyncChartsProcessorService.process` は Drive → Notes → Users。Drive は空の tickMajor で書込みなし。Notes/User は現在 UTC hour/day の local/remote total のみ補正し、履歴全体を復元しない | #200/#478 が実 handler・scheduler・停止再開・部分保存/再実行を比較する。#133 で重複移植しない |
| Meili 現在候補の全量投入 | SearchService の settings/indexNote/unindexNote と本家 CLI/scripts に全量再構築入口はない。現存 Note と現在設定から作る document は過去の engine 状態と一致しない | 通常更新 #174/#172、閲覧 #186、既存 engine の保持と切替 #139。新しい全量投入を追加しない |
| SQL/PGroonga index | PostgreSQL の業務行を DB が索引化する。アプリ管理の Meili document と異なる | DB 運用と #186/#139。アプリ再構築コマンドの対象にしない |
| 通常/Role/antenna TL | FanoutTimelineService の push/get/purge/remove は全履歴 backfill ではない。現在関係から過去の配送・休眠・trim・削除残留を復元できない | 通常更新 #174、閲覧 #185、Role #181、清掃 #199、保存済み Redis の保持と切替 #139。近似 backfill を追加しない |
| 投稿 counter/hashtag/featured/HLL | 保存済み PostgreSQL/Redis 値には削除済み投稿・時計・確率・過去設定等が反映され、現在件数や現在関係では代替できない | #174/#180/#184/#186/#195/#199 の通常更新・管理清掃と、保持・切替 #139。履歴値の再計算を追加しない |

本家ソースの blob 識別子、正本・保持・復元不能な情報、各候補の停止/drain/再開条件は [#132 の証拠と対応表](data-authority.md#133-への対応表と停止条件)に保持する。今回の source 再照合も同じ Git object を使い、旧 backend の作業ツリーや最新 upstream で置換していない。

## 完了条件への対応と残責任

| #133 の条件 | 今回の結論・証拠 |
| --- | --- |
| 実装前に対象データ・コマンド・fixture・必要 slice を固定 | 上表の5候補すべてで追加対象なし。#478 等の既存担当を維持し、実装へ着手しない |
| 対象データだけ保存し、通知・AP・webhook を発生させない | 保存処理を追加せず、投稿作成・通知・AP・webhook・stream の再実行経路も追加しない。新しい副作用処理の実行成功を主張するものではない |
| 途中失敗の残存状態・再実行結果と復元不能な情報を明記 | 履歴・近似候補の違いは上表と #132 に記録済み。chart の Notes 失敗時の Users 未実行、hour/day 部分保存、期間境界と再実行は #478 の比較対象。追加コマンドがないため、本 Issue 固有の失敗 fixture は対象なし |
| 対象なしなら比較表と既存担当への対応を成果物とする | 本表と #132 の比較表で充足し、動作しないコマンドを作らない |

**#133 は追加対象なしの対応レビューにより閉じられる。** chart 保守や完全停止切替の実行完了は示さない。照合基点では users chart に `resync()` が存在するが、`queue-workers.ts` に chart system handler 登録はなく、既存の `handoff-policy.ts` は scheduler と未対応 queue の未完了・failed job を拒否する。#132 の調査基点以降の部分実装を、#478 全体の完成や保守コマンドの利用可能性に読み替えない。

親 #131 は必要な保守の実装・比較と「再送しない」確認が残るため、本判定だけでは閉じない。#200/#478 と #139 も未完了のまま扱う。停止切替では全 writer/scheduler の停止、受理済み処理の drain/flush、DB・通常/専用 timeline Redis・Meili と設定の同一切替点での保全、再開後の旧 writer 不在を #139 が検証する。失敗・未対応 job/scheduler をデータの clear で回避しない。

別の保守入口や切替に不可欠な不足が確認された場合だけ、対象名・固定 source または必要理由・入力/保存先・fixture・停止/drain/再開条件・部分失敗/再実行を先に具体化して再選定する。この判定は将来の新機能を除外する承認ではない。

## 検証範囲

本成果物は #133 が指定する #132 との対応レビューである。固定本家の ResyncChartsProcessorService・Chart core・Drive/Notes/Users chart、SearchService・FanoutTimelineService・CLI/scripts を読み直し、基点の worker 登録・users chart・handoff 判定と照合した。実 DB/Redis/検索コマンドの追加がないため、製品の実行試験や停止下コマンド試験は行わない。既存 receipt/corpus/hash・inventory の実装判定は変更せず、過去の検証成功を再認定しない。
