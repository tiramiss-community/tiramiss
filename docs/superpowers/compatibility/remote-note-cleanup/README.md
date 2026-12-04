# Remote note cleanup (#515)

固定本家 `8e07cf085adf7009583d234a208e30436f020e26` の `CleanRemoteNotesProcessorService.process/computeProgress` と `QueueService` の `cleanRemoteNotes` 登録を対象とする。

各 HTTP / worker 子の通常資源起動で system queue に `cleanRemoteNotes` / `0 4 * * *` / `immediately:false` を冪等登録する。タイムゾーンを追加せず、本家同様に BullMQ の既定に従う。現行の本家9キーに属する他所有者の scheduler と、既存 `archiveAnnouncement`・3業務 queue を維持する。#478 / PR #706 で通常起動の旧定義清掃を接続したため、9キー以外の system scheduler は削除する。system worker は既定 concurrency 1、limiter なし。成功・失敗を7日間保持し、attempts は追加しない。新しい scheduler payload は `{ schemaVersion: 1 }` を保存し、固定本家由来の保存済み `{}` も受け入れる。管理 retry と BullMQ の指定済み attempts は既存の規則を維持する。未実装 system 名をデフォルト handler で成功させない。

業務モジュールは設定・時間・候補・削除・cursor の狭い窓口を受け取る。TypeORM adapter の再帰 CTE が remote / 期限 / reply / renote tree と clippedCount / pageCount / pin / favorite / local reaction を照合し、直接削除する。通常 notes/delete の stream・配送・count 更新を流用しない。statement timeout は既存 DB 設定（既定10秒、db.extraで上書き）を使う。時間上限と有効設定を毎バッチ再確認し、100開始・10–5000の適応幅、57014時の1/4縮小と軽量root退避、class23の継続を引き継ぐ。

cursor は通常 base Redis の既存 prefix 内 `cleanRemoteNotes:cursor`。job queue 専用 Redis へ移さない。処理済みバッチの root 最大IDだけを保存し、treeの子IDでは進めない。走査完了時に削除して次回を先頭へ戻す。DBの通常失敗では前のcursorを保持し、Redis喪失時は再走査する。DB削除後のRedis保存失敗はDB削除を巻き戻さずジョブを失敗させる。追加の永続台帳や復旧保証は導入しない。

## 比較

[実測revision・入力hash・実行ログ・初回失敗](verification.json) は runtime `fe5d9e4b1208e6e3db5cf895c5d9b4f92ce32c9a` に固定する。共有入力の履歴は限定した [runtime-component.json](runtime-component.json) で復元し、過去の測定を今回の成功へ付け替えない。

[corpus.json](corpus.json) の26入力と [observations.json](observations.json) は [source-probe.mjs](source-probe.mjs) が固定本家メソッドをASTからそのまま抽出し、実 PostgreSQL / Redis で実行した結果。NestのDI / logger / 時間とID codecを明示的に置換する。fixtureのIDは比較可能な数値文字列、生成境界は900、時刻復元はNumberで固定し、tree判定とcursorを単独比較する。production ID codecは通常worker process試験でaidxを使って検証する。本家full Nest起動 / HTTP比較ではない。

参照tree / local / 期限 / pin / favorite / localとremote reaction / page / clip、無効 / 空 / 時間上限 / 有効設定変更、保存cursor / 期限外cursorを比較する。候補CTEへ `pg_sleep(0.2)` を挿入し、専用接続の50ms statement timeoutを実際に発生させて100→25→10の縮小・退避・末尾を比較する。削除直前に実参照を追加し、favorite CASCADE / reply SET NULL と、専用RESTRICT参照の23503、trigger由来P0001を観測する。

source probeは本家constructorの該当for-of文を実行して実BullMQ schedulerを観測し、元processorも実BullMQ workerで実行する。新integrationは同じ26入力を保存済み観測と照合し、通常資源のscheduler・他所有者の保持・通常workerの旧payload・DB失敗後の明示retryを検証する。processは通常worker entrypointを停止・再起動し、時間上限cursor保持→続きの削除→次回の先頭再走査、BullMQ進捗 / job log とHTTP-onlyのscheduler登録を確認する。既存queue-runtimeとarchive試験も別に回帰する。

```sh
pnpm --filter backend-upstream sync:check
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
node docs/superpowers/compatibility/remote-note-cleanup/source-probe.mjs
pnpm --filter backend-next test test/unit/maintenance/clean-remote-notes.test.ts
pnpm --filter backend-next test:integration test/integration/remote-note-cleanup.test.ts
pnpm --filter backend-next test:process test/processes/remote-note-cleanup.test.ts test/processes/queue-runtime.test.ts
```

repo READMEの専用Composeを使い、並行実行ではDB / Redis / pubsub / Meilisearchの公開ポートとproject名を分ける。source再実行には固定本家のGit objectが必要。出力先を明示した場合だけ観測JSONを更新する。通常CIは保存済み観測を用い、source / corpus / 観測のhashと内容破損をcontract testで拒否する。

CI #666 の単体テスト修正は [ci-validation.json](ci-validation.json) に別記する。3つのテスト double を実際の4 queue・5 handlerとscheduler登録へ合わせ、Redis port1で対象28件と全単体6033件（既存skip1件）を検証した。初回28失敗と古いruntimeの測定は保持する。

## 保存payloadの版と意図した差異

[基本設計10.4（保存するジョブ・イベントの形式変更）](../../specs/2026-10-15-misskey-backend-redesign-design.md#104-保存するジョブイベントの形式変更) に従い、新しい `cleanRemoteNotes` scheduler は `schemaVersion: 1` を保存する。固定本家の空payloadに対する明示したmetadata差異であり、元の [observations.json](observations.json) は書き換えない。本家schedulerの期待値とは追加したdataだけを分離して照合する。

このjob名の受信形式は正確に `{}` または `{ schemaVersion: 1 }` の二つに限定する。未知の版、文字列等の不正な版、余分なfield、object以外は [基本設計13（エラーと成功の境界）](../../specs/2026-10-15-misskey-backend-redesign-design.md#13-エラーと成功の境界) の失敗境界で `INVALID_JOB_PAYLOAD` として保持し、cursor読取・清掃を開始しない。旧形式は固定本家と本PRの版付与前に保存された空payloadの直接読取であり、推測変換や任意の未versioned形式を扱わない。

旧形式の互換対象は現在のversion1期間に限る。将来非互換な版へ上げる際は、残っている `{}` / version1 の処理完了・読取・停止下変換を改めて決める。無期限の旧版互換や汎用migration基盤は導入しない。保存済みjobの保持・通常retryと保守的なsystem handoff判定は変更しない。

単体18ケースは旧形式・version1と不正形式を検証する。実PG/Redisの試験はschedulerが実際に作ったversion1 jobをpromoteして通常workerで実行し、その後に保存済み `{}` を処理する。未知・不正の3jobはfailedとなり、cursorも削除対象Noteも変化しないことを確認する。版metadataの実測は [payload-version-validation.json](payload-version-validation.json) に別記し、旧runtimeとCI修正の測定を保持する。実archive process4件も再実行し、起動期限試験の空集合判定をarchive jobへ限定した。

## 既知の挙動と残責任

本家と同じcheck/delete間の参照追加競合と、timeout退避時に11番目のrootも次回まで飛ばす挙動を維持する（[UF-025](../../../backend-next/upstream-findings/packages/backend/src/queue/processors/CleanRemoteNotesProcessorService.md)）。強い参照ロックや、過去に飛ばした候補を同日必ず再処理する保証はない。57014以外の候補取得失敗、class23以外の削除失敗、cursor Redis失敗は通常ジョブ失敗になる。

進捗とログはBullMQ raw jobをadapter内だけで扱い、業務にはplainな窓口を渡す。ログ文章・低throughput警告の文言は同一比較の対象外。ログ/進捗書込失敗は診断に残し、確定した削除を再実行しない。

Metaは既存通知更新cacheを利用する。設定の管理writerは#194、他system保守は#513/#514/#452/#200、停止下のsystem payload全体の引継ぎは#526に残る。保守的なhandoff checkerのsystem拒否を緩めない。#199/#114全体や本番切替の完成を意味しない。

## PR #706 の scheduler 試験補正

旧integrationはcleanRemoteNotes単独登録時に、任意の `other-owner` キーを保持する期待を置いていた。#478の本家相当の旧定義清掃を全通常起動へ接続した後は、このキーが廃止対象になる。payload/worker試験から旧キーfixtureを分離し、別の通常起動試験で現行 `tickCharts` の完全保持と、現行job名を持つ旧 `other-owner` キーの削除を確認する。過去の観測・実測は当時の限定範囲として保持し、[今回の失敗再現と実PG/Redis検証](../chart-schedulers/ci-validation.json)を別記する。
