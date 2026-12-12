# 下書き保存と予約登録・取消（#438）

基準本家は `8e07cf085adf7009583d234a208e30436f020e26`。
`notes/drafts/create`、`update`、`delete`、`count` を通常 HTTP に公開する。
同期した `MiNoteDraft` は本家 migration の `public.note_draft` を使う。
一覧は #485、予約実行と結果通知は #439 が担当する。親 #183 / #114 は継続する。

## 比較

`source-probe.mjs` は固定 Git オブジェクトから endpoint schema と callback、NoteDraftService の検証・保存・キュー操作、NoteDraftEntityService の描画、Note の可視性判定を読み出す。
固定時刻と明示的な repository・queue・UserLite / DriveFile / nested Note packer のテスト用実装で実行し、入力 hash、応答、保存行、キュー操作と残存 job を [observations.json](observations.json) に記録する。
固定本家の full HTTP / PostgreSQL / Redis は起動せず、新実装側で通常 listening HTTP・専用 PostgreSQL・実 Redis を用いて 21 ケース 68 ステップを照合する。
入れ子の描画は ID と detail による `clippedCount`、UserLite は ID、DriveFile は ID と所有者を比較する。他の描画フィールドは既存の共通 reader を使う。

- 本人の件数と他人の更新・削除拒否、全件上限と予約上限、添付所有、未知の公開宛先の保持、返信と Renote の可視性・ブロック・チャンネル制約を照合する。
- 更新は入力のあった項目を保存し、予約時刻と投票期限は省略時に解除する。更新前の `hasPoll` を保つため、投票の選択肢を更新しても投票の有無は変わらない。
- 予約 job の name に draft ID を使い、BullMQ の job ID は自動採番とする。`{ noteDraftId }`、遅延時刻、成功時 7 日・30 件と失敗時 7 日・100 件の保持を実 Redis で照合する。既存 job は `delayed`、`waiting`、`active` を payload で走査する。
- DB 保存後に非待機で予約を開始する。更新は旧 job の取消成功後に再登録する。add 失敗は保存行を保持し、取消失敗は旧 job を保持する。失敗は queue port に注入し、DB 行と実 Redis の残存状態を確認する。専用 DB の一時制約で INSERT 失敗時に job が作られないことも確認する。
- 通常 HTTP の資格・scope・凍結・移行済み判定、作成と更新で独立した本番 rate limit（認証済みユーザーと設定で切り替わる匿名 IP の両方）、保存済みの参照先消失、キュー操作の非待機と drain、同じ履歴からの schema 一致も実環境で検査する。

保存・件数検査・キュー操作は個別に実行する。競合時の強い上限保証や DB と Redis をまたぐ原子性は加えない。
新実装は、非待機の queue 失敗をログに記録してアプリの停止時に実行中の操作を待つ。
更新・削除の SQL 条件にも本人 ID を含める。更新対象が同時に消えた場合は `NO_SUCH_NOTE_DRAFT` を返す。
兼用する Note reader の既存のグラフ上限（深さ 64、取得 256 件）は draft の Renote 描画にも適用する。
予約時刻に達した job を処理する worker と停止下での予約 job 引継ぎ承認は #439 に残る。

## 検証結果と再実行

Node.js 26.4.0 / pnpm 12.9.1 で、固定本家 21 ケース 68 ステップ、通常 HTTP / PostgreSQL / Redis 27 件、近傍単体 897 件、同期テスト 5 件が PASS。sync:check・build・typecheck・shipping も PASS。

専用 Compose の起動方法とポート上書き変数は [backend-next README](../../../../packages/backend-next/README.md#検証) を参照。

```sh
node docs/superpowers/compatibility/note-drafts/source-probe.mjs
pnpm --filter backend-upstream sync:check
pnpm --filter backend-upstream test
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/note test/unit/job-queue test/unit/composition/http-app.test.ts
pnpm --filter backend-next test:integration test/integration/note-drafts.test.ts
node scripts/check-shipping.mjs
```
