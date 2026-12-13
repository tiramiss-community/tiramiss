# #346 投票の保存・stream・ActivityPub 配送

通常の `POST /api/notes/polls/vote` は `write:votes` の資格を要求し、凍結・移行済みアカウントを拒否する。投票は対象ノートの可視性、poll の存在、作者からの block、期限、choice、既投票の順に検査する。期限当日の同一ミリ秒は受付対象。単一選択では既投票を、複数選択では同じ choice の再投票を拒否する。成功応答は本文なしの 204。

| 境界 | 固定本家と新実装 |
| --- | --- |
| 保存と加算 | `poll_vote` を先に保存し、PostgreSQL の配列要素を 1 始まりで原子的に加算する。加算失敗時は投票行が残り、stream・配送を開始しない。異なる投票者の同時加算を実 DB で確認した。同一投票者の同時リクエストに対する既存の競合境界と `(userId, noteId, choice)` 一意制約を引き継ぐ。 |
| stream | 加算完了後に `noteStream:<noteId>` へ `pollVoted` を送る。可視性を含む既存 envelope に `{ choice, userId }` が入り、WebSocket の既存 `noteUpdated` 経路が処理する。 |
| リモート作者 | 保存されたノートの `userHost` があるとき、作者の個人 inbox に投票者の署名で `Create(Note)` を通常キューへ投入する。投票元 `inReplyTo`・choice 名・`#votes/<id>` を含む。作者取得は stream 開始後も HTTP の処理内にあり、取得失敗時は Question Update を開始しない。 |
| ローカル作者 | Question Update は現在のノート・作者を確認し、`localOnly` またはリモート作者の場合は配送を抑止する。現在の票数を含む Question を描画し、作者の署名で remote follower inbox と accepted relay にそれぞれ配送する。relay には既存 LD 署名も付く。 |
| 配送・終了 | 通常 deliver worker が本文・Digest を保持して失敗を再試行する。Redis 公開とキュー投入・Question 描画は HTTP 成功を待たせず、開始済みの処理は通常停止で待つ。失敗はログに記録する。 |
| 読み取り | 既存 `notes/show` が得票数と閲覧者の `isVoted` を、既存 poll-ended reader が投票行に基づく対象を取得する。 |

## 比較と再実行

固定本家は `8e07cf085adf7009583d234a208e30436f020e26`。単体比較は上記 SHA の Git オブジェクトから、投票 API の callback と `isVisibleForMe`・`renderVote`・`PollService.deliverQuestionUpdate`・`renderUpdate` のメソッドを取り出して実行する。DB/時刻/Redis/宛先・Question 本文描画を明示的に束縛し、業務エラー、保存開始・加算失敗・stream、remote Create 本文と Update envelope/宛先分岐を比較する。本家フルサーバーの測定は範囲外。

結合テストは PostgreSQL の既存 migration、通常 HTTP 構成、Redis 購読・通常 BullMQ worker、HTTP inbox fake を使う。認可・入力と可視性、重複、PG overflow、保存・表示・終了通知対象、remote actor の個人 inbox、通常の 503 再試行、followers と relay の署名・票数を検査する。再試行は遅延が 60–72 秒に設定されたことを観測し、テストで promote して同じ本文と Digest の再送を確認する。

```sh
pnpm --filter backend-next test test/unit/note/poll-vote-source.test.ts test/unit/composition/http-app.test.ts
pnpm --filter backend-next test:integration test/integration/poll-vote.test.ts test/integration/poll-ended-job.test.ts
```

通常経路を実装したコミットは `3241e3e0f673f7ff2cc8ef7ff0504f294c61fea2`。本家メソッドとの比較 21 件と HTTP 構成の 27 件が PASS。実依存は投票 7 件・poll-ended 13 件・推薦 15 件の計 35 件が PASS。推薦の同一 PG / 固定本家比較は `BACKEND_NEXT_UPSTREAM_PATH` を指定して実行した。typecheck・build・shipping も PASS。

ストレージ定義と pollEnded 実装は既存の本家同期・通常 worker を利用する。表示と Question 再読込には既存の Note/AP 描画を使う。Question 本文の保存直後の読取は主 DB に送り、通常 follower 宛先は既存の read routing を使う。block は PG の現行行を問い合わせるため、本家キャッシュとは伝播時点が異なりうる。inbox の投票受付とその内部 `PollService.vote` の呼び出し元は #195 に残る。投票推薦の担当は #489。親 #184 のその他の更新・副作用は各子 Issue を参照する。
