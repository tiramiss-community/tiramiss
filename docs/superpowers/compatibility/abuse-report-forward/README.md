# #536 通報のリモート転送

通常 HTTP の `admin/forward-abuse-user-report` で、モデレーター以上と委譲 scope `write:admin:resolve-abuse-user-report` を確認する。対象がリモートかどうかは通報行に保存された host で判断する。不存在は専用 ID の 404、ローカル対象と既転送は 500 を返す。成功は 204。

固定本家と通常 HTTP は、scope が足りないモデレーターに対し、通報 ID が欠落していても、存在しない有効な ID でも 403 を返す。

ロール表の読み取り障害は実測していない。コード上は #532 と同じく、新実装が認可情報を先に取得するため、本家がロール照会を省く root や照会前に 403 を返す凍結ユーザーでも、照会に失敗すると 500 になり得る。

通報行の `forwarded` を確定してからシステム actor と現在の対象ユーザーを読み、対象 URI と通報本文から Flag を組み立てる。ActivityStreams context と UUID を付け、システム actor の ID を使って個別 inbox に投入する。shared inbox が存在していても個別 inbox が null なら投入は発生しない。監査 `forwardAbuseReport` は操作したモデレーターと変更前の通報行を記録する。

保存失敗では後続に進まない。保存後の actor 取得失敗では 500 と転送済み行が残り、投入や監査は発生しない。Redis の投入失敗は 204 と監査を維持する。新実装は投入失敗を診断し、監査とともに停止時に開始済み処理を待つ。HTTP が成功しても配送が完了したとは限らない。配送先が 503 を返すと既存 worker が同じジョブを遅延再試行し、転送済みフラグを保持する。

固定本家と同じ 2 回の通報読取と無条件更新を行う。実 PostgreSQL の行ロックで 2 件の UPDATE を待機させ、両方が未転送の行を読んだ場合を比較した。固定本家と新実装はいずれも 204 を 2 回返し、異なる Flag ID の投入と変更前の通報行を含む監査を 2 件ずつ残す。セッションをまたぐ障害からの再送はこの比較の範囲外。Flag 受信は #195、通知は #355/#356、解決は #447 が追う。

## 比較と再現

固定本家 `8e07cf085adf7009583d234a208e30436f020e26` の endpoint、認可、forward、actor の既存行読取、renderFlag、addContext、context、QueueService.deliver、digest、監査書込みを実行した。fixture manifest に元ファイルと抜粋の SHA-256 を記録した。本家側の認証は取得済みの actor と permission を注入し、リポジトリ・監査 insert・Queue.add は実 PostgreSQL／Redis を使う。新実装側は listening HTTP と実トークン、通常の DB／キュー接続を使う。本家サービス全体の起動や本家 worker は比較に含まない。

両側が投入したジョブの宛先・retry/保持オプション・本文バイト列・digest を比較した。各側が独立に生成した UUID は置き換えて本文を比較し、digest は実際の本文ごとに検証した。新実装の既存 worker からループバックの fake AP へ 503 と 202 の 2 回を送り、同一ジョブと本文、システム actor の鍵による HTTP Signature と Digest を検証した。retry の待機値を検査後、BullMQ の promote で試験中の待機だけを短縮した。

専用 PostgreSQL と Redis を起動し、必要に応じて `BACKEND_NEXT_TEST_DB_PORT` と `BACKEND_NEXT_TEST_REDIS_PORT` を指定する。

```sh
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/composition/http-app.test.ts
pnpm --filter backend-next test:integration test/integration/abuse-report-forward.test.ts test/integration/abuse-reports.test.ts test/integration/deliver-queue.test.ts
```

初回実装の実測は build・typecheck・共通チェック、HTTP 組み立て単体 27 件、転送の直接比較 15 件と既存通報・配送キュー 42 件が PASS。初回の転送比較は 13 件が成功し、監査 fixture の分離と Redis 接続の取得に起因する 2 件を修正した。[初回実測の入力](evidence-r1.json)

PR #758 のレビュー追試は build・typecheck・共通チェック、HTTP 組み立て単体 27 件、転送の直接比較 18 件と既存通報・配送キュー 42 件が PASS。認可優先順の 2 件と、同時転送の 1 件を加えた。[レビュー追試の入力](evidence.json)
