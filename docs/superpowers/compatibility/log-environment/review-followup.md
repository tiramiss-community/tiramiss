# #687 の診断テストと過去証跡の追補

基準は `5f21356aeb`。製品 logger の変更は追加しない。元の [verification.json](verification.json) と過去の測定記録は保持する。

最初の広域契約検査で actor-instance-registration の過去証跡検査が失敗した。固定 `6a8fba2ff88d5d6c90109568f177d6db4a5aeec4` の clean worktree では同じ assertion が成功し、#687 の入力では post-save テストの import 変更で失敗した。終端の `validatePostSaveIdleFixture` が生の現在ファイルを直接検査していたためで、既存 `projectParallelInput` に封印済みの期待 hash を渡してから検査・patch するよう接続した。狭い回帰テストの修正前失敗と修正後成功、元の actor assertion の修正後成功を保存する。古い入力の持込み・未知の追記・production/receipt/log の改変の拒否を維持する。

結合テストの接続で同じ形の `deliver-queue.test.ts` の終端検査も失敗したため、`worker-logging-integration-evidence.mjs` に同じ限定投影を適用した。既存の改変拒否テストを実行し、過去の receipt・件数・source hash を更新しない。

変更した結合テストを参照する終端 reader を追加で照合し、drive-folder observation と hashtag oracle にも同じ未接続を再現した。これらも封印済み hash への正確な投影を通す。依存検査の許可は既存の `./parallel-inputs.mjs` だけへ拡張し、他の非 builtin import・subprocess・未知の入力改変は引き続き拒否する。folder pubsub と meta-cache CI の経路、および最終の actor history も検証する。

Web レビュー [4783796575](https://github.com/tiramiss-community/tiramiss/pull/687#discussion_r4783796575) は、test launcher が親の MK フラグを継承することで再現した。親へ `MK_QUIET=1` と `MK_VERBOSE=1` を設定した実 Supervisor 試験が修正前 2 failed / 7 passed となり、launcher で両フラグを空へ戻した後は成功した。明示的な case 指定はその後に上書きする。レビュー [4783796588](https://github.com/tiramiss-community/tiramiss/pull/687#discussion_r4783796588) に対して、quiet/off 分岐と設定不正時の検査は、JSON 抽出後の空配列から stdout と stderr を合算した生の `child.output()` の空文字列へ変更した。テスト runner 自身の既存 pg deprecation warning は記録に残るが、quiet の子の捕捉出力は空であり、警告をフィルタして成功扱いにはしない。

CI [run 47092314122 / job 144204189716](https://github.com/tiramiss-community/tiramiss/actions/runs/47092314122/job/144204189716) は Vitest の `NODE_ENV=test` で 27 files / 46 tests が失敗した。実ログの失敗一覧と照合し、肯定的な診断 assertion を持つ結合テスト26ファイルを共通 `createTestLogger` へ接続した。これらは失敗25ファイルと、同様の肯定的な診断検査を持つ note-instance-counts を含む。残る2ファイルは CLI を直接起動する diagnostics と migration-proof で、子 CLI の環境を明示した。ログを観測しない caller と秘密の非出力だけを確認するテストの import は変更しない。並行 migration の環境設定を維持する。

[review-predecessor.json](review-predecessor.json) は今回の test 入力30ファイルの正確な差分を保持する。[review-verification.json](review-verification.json) に今回の入力、実行、成功ログ、最初の失敗と限界を記録する。結合750件、CLI結合9件、親フラグ指定下のprocess23件、終端 reader 77件、最終 actor 履歴5件が成功した。近傍契約検査は32件成功・任意の本家 checkout 検査1件skip。完全な root 契約検査は新しい CI head で再実行する。初回の広域 run は修正前のモジュールを読み込んでおり、修正後の成功とは扱わない。#578/#138/#135 と全初期機能の完了を意味しない。
