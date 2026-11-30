# CleanRemoteNotesProcessorService.ts

## UF-025: 候補判定と削除の間の参照追加、およびtimeout退避範囲

固定本家: `8e07cf085adf7009583d234a208e30436f020e26`。対象: `packages/backend/src/queue/processors/CleanRemoteNotesProcessorService.ts` の候補CTE・`notesRepository.delete` と timeout fallback。

候補判定と削除は別statementで、参照保護を削除時に再確認しない。判定後に追加したfavoriteはnote削除のCASCADEで消え、追加したlocal replyは親が削除されreplyIdがNULLになる。既存参照があればtree全体が保護されるが、追加競合まで保証しない。class23を継続する処理はCASCADE/SET NULLの競合では発火しない。

最小batchのtimeout fallbackは11件を取得し、`idWindow.at(10)` を保存する。次のCTEは `note.id > cursorLeft` なので11番目も今回の走査から飛ばす。コメントの「10件」と実際の範囲が異なる。次回先頭へ戻る走査で再評価する。

新実装は両方を引き継ぐ。独自の強い参照ロックや再試行保証を追加しない。変更する場合は通常参照writerとの整合と本家との差異を別途判断する。[#515の実PG/Redis比較](../../../../../../../superpowers/compatibility/remote-note-cleanup/README.md)の `race-favorite` / `race-reply` / `timeout-skip` を参照。本家への外部報告は行っていない。
