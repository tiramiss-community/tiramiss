---
name: porting-upstream-changes
description: Use when analyzing or porting a fixed misskey-dev/misskey commit range into backend-next, including carried work, previously satisfied requirements, and changes touching intentional differences. Must be consulted before declaring upstream behavior ported; mechanical Entity or migration synchronization alone uses backend-upstream's guide.
---

# 本家差分の分析・動作移植

成果物は、本家の固定入力から契約・新実装・検証・台帳状態までを追える追従記録。
[GOALS](../../../docs/backend-next/GOALS.md) → [ROADMAP](../../../docs/backend-next/ROADMAP.md) → 対象Issue・親 #134 / 全体 #114と先行機能を確認する。
調査・編集対象の `backend-next/AGENTS.md` / `backend-upstream/AGENTS.md` を読む。
台帳の形式・状態・取り込み頻度は [#135の手順](../../../docs/backend-next/upstream-ledger/README.md) を使い、別スキーマを作らない。

## 入力を固定する

- 本家リポジトリ、完全40桁の `from` / `to`、forkの検証snapshot、機械同期manifestの固定SHAを別々に記録する。
- 前回台帳と全未解決IDを読み、`carryIn` と突き合わせる。初回の空配列には理由を付ける。持越しを今回の差分一覧だけで消さない。
- 本家の祖先関係、全コミットと第一親差分path、最終差分pathを取得する。`git diff --no-renames --name-only -z` を使い、backendだけでfilterしない。実diffも読む。
- Git不足は必要履歴を取得するか検査不能として残す。推測したpath/commit一覧をPASSにしない。

並行作業中の固定SHA変更は調整事項として記録する。スキル試行のためにmanifestを更新しない。
基準更新が必要なら、他担当の停止・切替を調整する独立作業へ渡す。

## 契約を取り出し、実現箇所へ結ぶ

各pathから、変更前後の入力・結果・エラー・認証/認可・保存・副作用・通常retryのうち関係する条件を抽出する。
呼出元・周辺コード・テスト・backend外の設定/依存/生成型/CIも読む。途中だけに存在する変更もIDへ結ぶ。
1コミットの複数契約を分け、同じ契約の複数コミットをまとめる。path→IDとID→元コミットの両方を照合し、抽出レビューを契約のテストと別に残す。

新実装の UseCase・Policy・参照処理・アダプタへ割り当て、受入条件と最も近い検証を先に決める。
旧Service構造・DI・fork固有機能を複製しない。Entity/migrationの物理同期は既存の `pnpm --filter backend-upstream sync` と `sync:check` に委ね、管理ファイルを手編集しない。

| 判断 | 行の扱い・次の行動 |
| --- | --- |
| 新機能/修正が必要 | `要対応`。新設計の所有箇所へ必要な実装を行い、受入検証後だけ `対応済み` |
| 既存実装で満たす | 実現箇所を示し同じ受入検証を実行。成功後 `対応済み` |
| 該当する契約への影響なし | 読解根拠・理由・判断者/日付を付け `影響なし` |
| 採用しない仕様判断 | GOALSに照らした明示的承認の根拠を付け `見送り`。納期・検証不足は `要対応` |
| 承認済み意図的差異に触れる | 既存承認へリンクし、維持/変更の影響を再評価。`intentionalDifference` と判断履歴を残し、必要な検証を行う |
| 判断不能/実装場所不明 | `未評価`。不足情報・担当・次の調査を明示。承認待ちの仕様差も勝手に見送りへ変えない |

## 実行して台帳を更新する

変更範囲に合う unit / HTTP / 実DB・Redis / process / source比較を選ぶ。
本家と新実装の入力・環境・doubleの範囲を固定し、コマンド・結果・実現箇所・限界を `verification.md` に残す。
比較用コードや既存テストの成功だけで、未実装の業務動作をPASSにしない。

新batchは `extraction.json`・`ledger.json`・`verification.md` を保存し、前回/途中状態は上書きしない。
既存checkerの `checkLedger` / `checkGitExtraction` を対象batchへ適用する。固定例用CLIのJSON読込先に注意する。
受入条件・実現箇所・PASS証跡が揃った行だけ状態を更新し、全持越しを含む `releaseDecision` とblockerを照合する。
抽出のPASS、個別契約のPASS、差分のDELTA_PASS、製品リリース承認を分ける。
未評価・要対応はリリース不可。全行完了でも `productReleaseApproved: false` を維持する。

引継ぎ前は [ルートの共通チェック](../../../AGENTS.md#共通チェック) を実行し、残行・次の作業・固定SHA調整事項を示す。
スキル呼出しはmerge・公開・外部送信の許可を増やさない。実行は既存のユーザー承認範囲に従う。

[実差分の一巡と固定判断例](../../../docs/backend-next/upstream-ledger/porting-136/verification.md) は手順検証用。現在の全体機能台帳を置き換えない。
