# 投稿状態・差分一括取得 (#482)

親 #183、全体 #114。固定本家 `8e07cf085adf7009583d234a208e30436f020e26` の `notes/state` / `notes/show-partial-bulk` を通常HTTPへ接続する。

- `state`: 認証と `read:account` を要求し、現在の凍結を判定する。本人のfavoriteと、`threadId ?? note.id` のthread muteをbooleanで返す。保存済み投稿の可視性は判定しない。本家の `findOneByOrFail` に従い、不存在は `INTERNAL_ERROR`。
- `show-partial-bulk`: 公開API。1〜100件の `misskey:id` を受け、重複IDは一件にまとめ、不存在・不可視を除く。結果順はDB取得順で、入力順への並べ替えはしない。本人・宛先・返信先・mention・following・remote同士の分岐を共有visibility policyで判定する。
- reactionは保存値と有効なRedis bufferを合成してから、0以下を除去し、legacy/local表現を正規化する。remote reaction emoji URLを添える。`myReaction` や投稿全文は返さない。bufferの保存・消去・bakeは行わない。

## 比較方法と検証範囲

`source-probe.mjs` は固定Git blobからendpoint callback / input schema / access metadataと `NoteEntityService.fetchDiffs`・`isVisibleForMe`・reaction変換を抽出して実行する。`observations.json` は39ケースとsource blob/SHA-256、corpus hashを記録する。Repository・buffer取得・emoji URL lookup・アクセス事実は明示的doubleである。full upstream HTTP serverを起動した比較ではない。

同じcorpusを `test/integration/note-state-read.test.ts` で通常のlistening HTTP・専用PG・実Redisに再生する。39比較と追加のscope/凍結gate・100投稿×400絵文字の共有キー取得を確認し、各読取後のNote/favorite/thread mute行とbuffer hash/pair sorted setが変わらないことを検査する。認証トークンの既存利用日時記録は共通認証処理の範囲。DBとbuffer障害は内部エラーを返す。単体は本人分岐、合成順、取得順と部分除外、入力gateを確認する。

```sh
node docs/superpowers/compatibility/note-state-read/source-probe.mjs --check
pnpm --filter backend-next test test/unit/note-state-read test/unit/composition/http-app.test.ts test/unit/note/render-note.test.ts
pnpm --filter backend-next test:integration test/integration/note-state-read.test.ts test/integration/note-personal-state.test.ts
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
node --test scripts/note-state-read-contract.test.mjs scripts/backend-contract-inventory.test.mjs
node scripts/check-shipping.mjs --base 16705d044a
```

本家 `fetchDiffs` はguestの `ugcVisibilityForVisitor: none` を空配列にする一方、`local` のremote投稿や作者のsign-in制限・時刻による非表示を通常packと揃えていない。既存本家の明示TODOを含む挙動を維持し、corpusで区別する。一般投稿表示の規則へ置き換えない。reaction/favorite/thread muteの更新、reaction producerとbake、親#183/#184/#114全体、完全停止切替はこのsliceの完成には含めない。

検証は専用Compose project `tira-round482`（PG55432 / Redis56379）とテスト毎の独立DB/Redis prefixを使用する。既存環境や本番データは使用しない。過去の比較receiptを今回の実測へ書き換えず、新しい共有入力の変更だけ `compatibility-predecessor.json` に記録する。

## 並行変更との証跡整合

`current-evidence.json` は、runtimeの最終近接検証 `9980eb6da4` と、proofだけを変更した `80871e1c99` の実行を分ける。以前のreceiptは `pre-composition-evidence.json` にそのまま保存し、古い全体台帳hashや旧validator入力を現在の測定として扱わない。現在の台帳検査は、このIssueが所有する2行と生成整合だけを検査する。

固定した #654 `bfe9a76`、#659 `d02b6a13f6` と実際にGitでマージした単独・2組・3組を確認し、domain/helper/Reversi/attachedの契約試験は順に17・20・26・29件成功した。4構成すべてで台帳生成検査が通り、実マージに競合はない。有限bridgeは旧favorite比較基準と現在のroute期待値を結び、共有helperはpatchの一致と復元後の全体hashが確認できた既存の親だけを辿る。UTF-8、途中の測定入力、未記録の内部/末尾変更を検査する。これらは新たなHTTP/PG/Redisの再測定ではない。
