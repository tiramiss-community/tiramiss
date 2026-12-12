# 下書き保存と予約登録・取消（#438）

基準本家は `8e07cf085adf7009583d234a208e30436f020e26`。
`notes/drafts/create`、`update`、`delete`、`count` を通常 HTTP に公開する。
同期した `MiNoteDraft` は本家 migration の `public.note_draft` を使う。
一覧の比較結果は [#485 の節](#本人の下書き一覧485) に記載する。予約実行と結果通知は #439 が担当する。親 #183 / #114 は継続する。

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

## 本人の下書き一覧（#485）

通常 HTTP の `POST /api/notes/drafts/list` は `read:account` を要求する。本人の行を ID 順で取得し、`scheduled` は保存済みの `isActuallyScheduled` に適用する。`null` と省略は全予約状態を含む。ページングは #305 の共通処理を使い、ID と日付の境界は排他的とする。ID 指定は日付指定に優先し、下限だけなら昇順、そのほかは降順。既定 30、上限 100。

[固定本家の probe](list-source-probe.mjs) は `8e07cf085adf7009583d234a208e30436f020e26` の endpoint callback、入力検証、認可・エラー変換、QueryService、AIDX、NoteDraft の `packMany` と `pack` を抽出して実行する。固定 source の SHA-256 は `--manifest` で出力できる。通常 HTTP で新規保存した行と既存形式の行を含む同じ専用 PostgreSQL を、probe 側でも TypeORM で取得する。API 共通処理に渡す認証情報と UserLite・DriveFile・入れ子 Note の描画はテスト用入力を使う。入れ子は ID と詳細表示の `clippedCount`、UserLite は ID、添付は ID と所有者を比較する。本家サーバー全体と共通 packer の描画全項目は比較範囲外。

29 ケースで本人行の分離、予約フラグと予約時刻、既定・最大件数、ID・日付カーソルの優先順、空結果、添付の順序、関連行消失、返信と Renote、poll、入力エラーと資格・scope・凍結・移行済みの判定順を照合する。欠落した添付は `files` から除外し、保存済み ID は返す。返信・Renote の欠落は `null`、チャンネルの欠落は項目省略となる。読取の前後で下書き行と Redis の予約 job を照合する。

新実装はページ内の参照材料をまとめて取得する。共有 Note reader の参照グラフに対する深さ 64 の上限を適用する。予約実行・結果通知は #439 に残る。

Node.js 26.4.0 / pnpm 12.9.1 で、固定本家との直接比較 29 ケース、通常 HTTP / PostgreSQL / Redis 28 件、近傍単体 682 件が PASS。sync:check・build・typecheck・shipping も PASS。

専用 Compose の起動後、固定本家の Git オブジェクトを参照できる worktree で実行する。`BACKEND_NEXT_COMPARE_DRAFT_LIST` を省略する通常 CI も、本家 Git オブジェクトに依存せず HTTP・PG の同じケースを検証する。

```sh
pnpm --filter backend-next... build
BACKEND_NEXT_COMPARE_DRAFT_LIST=1 pnpm --filter backend-next test:integration test/integration/note-drafts.test.ts
node docs/superpowers/compatibility/note-drafts/list-source-probe.mjs --manifest
```

### ページ内の添付・絵文字参照が多い場合

100 件の下書きがそれぞれ 41 段の Renote を持つとき、各 Note に 16 件ずつ参照があると添付 ID と絵文字の名前・ホストはそれぞれ 65,600 件になる。添付 ID、絵文字の名前とホストは、TypeORM の `Any` で各集合を PostgreSQL の配列パラメータ 1 個として渡す。

専用 PostgreSQL と通常 HTTP を使った回帰ケースでは、修正前の HTTP 500 を再現し、修正後は 100 行と全 Renote の順序、末端の実在する添付・絵文字を確認した。固定本家との直接比較 29 ケースを再実行し、下書き・`notes/show`・`notes` の結合 71 件、近傍単体 682 件、typecheck、shipping が PASS。初回の台帳には初回比較時点の SHA を記録している。
