# 作業表（第5章 `modules` の分）

前提と、行を消す条件は、第3章の作業表と同じ。パスは、特に書かない限り `packages/backend-next/src/` からの相対。数は `develop` の `428651dfa0` のもの。

## 決まりごとの、今の状態と直す課題

### UseCase の形

| 決まり | まだ無いもの | 今の状態 | 課題 |
| --- | --- | --- | --- |
| 5.1 | — | ポートを順に呼ぶ手順が `composition` にある（`posting-*.ts` の6本、`user-hashtags.ts`、`actor-instance-registration.ts` など）。UseCase が別の UseCase を呼ぶ箇所は、数えていない。ポートを受け取る共通の手続きは、`modules/note/fanout-timeline.ts` の `readFanoutTimeline`、`modules/note/pack-note-page.ts` の `packNotePage`、`modules/note-draft/validate.ts` の `validateDraft` などがある（全件は数えていない） | `modules` へ移すのは #768（8ファイル）と #771 |
| 5.2 | — | 資格不要の13ファイル（`http` 9、`composition` 4）は、UseCase の外で入力を検証している。このうち `composition/test-controls-http.ts` の `reset-db` は書き込みで、検証器はすでに `modules/test-controls` にある（移すのは、検証を呼ぶ位置）。Role の整形の関数は `http/role-response.ts` にあり、`http/role-api.ts` と、管理画面のユーザー情報を返す `composition/admin-users-http.ts` が呼んでいる | #775 |
| 5.3 | — | 生成関数89個のうち、操作ごとのメソッドが52、単一の関数が12（`3aeba0cad0` で数え直すと、操作が1つで、関数をそのまま返すものは、HTTP に14、ジョブに2、後処理に7。どれも、その機能の PR が、操作の名前を付けたメソッドを持つ値を返す形に直す）、操作の名前を文字列で受け取る関数が25。引数の並びは22通り（多いのは `(access, input, now)` 27、`(access, input)` 17）。ユーザーの ID を受け取る UseCase が11エンドポイント分ある。`notes/create`・`notes/delete`・`notes/unrenote` は、`AccessRequest` を受け取らない | #775（最大で `modules` 68ファイル、テスト60ファイル）。書き込みの3パスは #770（`AccessRequest` を受け取る形にし、共通の読み取りの関数を窓口に渡し、`NoteCreateActor` を無くす。note の段階3。第4章の作業表 4.8）。ジョブの入力の型のうち、`platform/job-queue` にある4つ（`PollEndedJob`・`AnnouncementArchiveJob`・`StoredUserWebhookJob`・`StoredSystemWebhookJob`）は、業務の型を `modules` に宣言する。直すのは、notification、announcement、user-webhook、system-webhook の PR。ユーザー webhook の配送の入力は、`type` が文字列、`content` がオブジェクトの型にし、投入する側の `UserWebhookEvent` とは分ける（検証は、種類を絞らない）。保存の形が業務の型と違うもの（告知の `autoArchiveAt` は、保存が数値、業務の型が `Date`）は、保存の形の型だけを `platform/job-queue` に残す |
| 5.4 | 本家が出す列をすべて書いた業務の型。機能ごとの小さな設定の型 | Entity の行が業務コードへ渡る箇所が約138（65ファイル）。型を緩めた経路は、ノートの `rawNote`、チャンネルの `raw`、削除の `auditNote`、リバーシの対局、下書きの `readVisibleUsers`。設定の行の全体がポートへ渡る箇所が12 | #777。ノートの `rawNote`・チャンネルの `raw`・削除の `auditNote` は、項目を書いた型にし、`visibleUserIds` をキャストで取り出す箇所を無くす。返信先・Renote 先の行が欠けたときの扱い（今は黙って `null`）は、型で必須か任意かを決める。ユーザーの行をそのまま返す3実装（`note-drafts`・`page-write`・`user-pins`）は、呼び出し元を読む共通の関数への置き換え（#772）で直る |
| 5.5 | 「待たずに始める」ポートの `platform` の側の実装（第3章の作業表 3.24。監査のポートの実装は #775 が作る） | `modules` の9ファイルが、実行中の処理を自分で覚えている。HTTP の後の処理が4（`abuse-reports/public.ts`・`page/read.ts`・`page/interactions.ts`・`queue/admin.ts`）、worker の中の処理が4、実際には完了を待っているものが1（`url-preview/preview.ts`）。`setTimeout` を呼ぶのは `clip/updates.ts` だけ。後処理の UseCase にあたるもののうち、待たずに始めるものは、連合への配送の3つ（`modules/federation` の `note-deletion.ts`・`pin-delivery.ts`・`poll-delivery.ts`）、連合先の登録（`composition/actor-instance-registration.ts`）、お気に入りの実績（`composition/favorite-achievements.ts`）などがある（全件は数えていない）。投稿の後の処理は、`platform/note-post-save.ts` の `createNotePostSaveWork` → `modules/note/created-events.ts` → `modules/federation/note-delivery.ts` → `modules/federation/relay-delivery.ts` の4段で、どの段も、下の段の完了を待ち、失敗をまとめている。4段とも、後処理の UseCase にあたる。追跡に渡す単位は、いちばん外側の、投稿の後の処理の全体。リレーへの配送は、ほかの3つの配送も、完了を待って呼ぶ。4つとリレーへの配送は、`platform/connect-resources.ts` が組み立てている（組み立てを `composition` へ移すのは F55） | HTTP の後の4ファイルは #775（`page/read.ts` の書き戻しだけは、土台の F60 が、`platform/database` へ移して待つ形にする。触るファイルは、全体の進め方の F60 の行）。worker の4ファイルのうち `chart/clean-charts.ts` は、chart の PR が、覚える `Set` を消す（6.19。第6章の作業表「直すときに守ること」）。残る3ファイル（`maintenance/daily-cleanup.ts`・`retention/public.ts`・`federation/deliver-job.ts`）の `Set` は、それぞれの機能の PR が消す（下の「直すときに守ること」）。`url-preview` は、今のまま残す。`clip/updates.ts` は #771。リレーへの配送は、呼び方と待ち方を残す（署名の値を Activity に入れる処理だけは、federation の段階3が `modules/federation` へ移す）。`createNotePostSaveWork` を `modules/note` へ移すのは、note の段階1（起動と追跡の部分は、`platform` に残り、#776 が共通の追跡に替える）。開始元のポートを、追跡を通す形につなぎ直すのは、開始元の機能の PR（投稿と削除は note の段階1、投票は note の段階4） |

### 認可

| 決まり | まだ無いもの | 今の状態 | 課題 |
| --- | --- | --- | --- |
| 5.6 | 呼び出し元を読む・レート制限を消費する・判定するを1回で行う、非同期の `access.authorize`。`needsCaller` と `checksAccount` の2つの条件 | 今の `access.authorize(事実)` は、渡された事実だけで、同期で判定する。呼び出しは `modules` に80行・71ファイル、`createAccessRequest` を呼ぶテストは67ファイル・101か所（`3aeba0cad0`）。「資格を確かめ、事実を読み、判定する」の3行が約30か所に書かれている。scope は、認証結果を作る時点で判定している | #772。窓口は F42、今の形の呼び出しを、並べて残せる名前に替えるのは F44、共通ルータの側は F45。使う側は、機能の PR が替える。1つの操作の中で、認可の後に、ロックしてからもう一度判定しているもの（`modules/page/write.ts`・`user-webhook/public.ts`・`user-pins/public.ts`）は、中で読み直す形を保つ |
| 5.7 | 認可要件の「移行済み」と「ロールポリシー」の段 | 移行済みの判定を20ファイルが、ロールポリシーの判定を4機能（invite・emoji・avatar-decoration・channel の作成）が手書きしている。ユーザー検索の判定は `composition/user-search-http.ts` にある。`notes/favorites/create` は、scope と移行済みの順が本家と逆 | #772。ユーザー検索の判定は、`composition` から共通の認可へ移す。定義は資格を必須にしないままにする。閲覧者がいないときの 401 は、UseCase（`modules/search/users.ts:87-89`）から共通ルータへ移す（4.9。F45。入力が不正でも 401 が先に返ることは変わらない）。401 は、本家の応答ではなく、backend-next の決定（本家は、匿名だと 500 になる）。scope の無いトークンを受け入れること、凍結の扱い、ポリシーの不足が 403 になること、管理者と root の免除、入力の検証との順は、既存の応答を確かめて保つ（`test/integration/user-search.test.ts`）。免除の順も保つ。今は、材料を読んだ後、root ならポリシーの値を計算せずに通し、それ以外はポリシーの値を計算してから、検索が許されているか、管理者なら通す。保存されたポリシーが壊れていて計算が例外になるとき、root は成功し、root でない管理者は 500 になる（同じテストの115〜142行が確かめている）。invite・emoji・avatar-decoration は、今は、管理者ならポリシーを計算せずに通す。機能の PR で、同じ順（root、ポリシー、管理者）に揃える。`notes/favorites/create` の順は本家と同じになる（移行済みと scope の不足が重なったときに、移行済みの拒否が先になる。全体の進め方の「挙動を変えると決めた箇所」） |
| 5.8 | 共通のエラー `RateLimitExceeded`。窓口の中の消費 | 25のエンドポイントの UseCase が、自分のポートで消費する。事実を読むポートの中で消費するのが2ファイル（`composition/user-webhook-http.ts`・`system-webhook-admin-http.ts`）。超過の投げ方は5通りで、`composition` に自前のクラスが5個ある。`composition/note-draft-http.ts:36` は、本番以外では、係数を求める前に戻る | 窓口の中の消費は #772（F42）。共通のエラーは #775（F40）。UseCase の制限のポート、手書きの消費、自前のクラスを消すのは、機能の PR（`platform/note-rate-limit.ts`・`note-delete-rate-limit.ts` は note の段階3）。超過の ID と文言が今と変わらないことを、機能ごとに確かめる |
| 5.9 | 材料と基準時刻から、事実とポリシーの値をまとめて返す `modules/role` の関数。`role()` を持つ、呼び出し元の値の型（`modules/access`） | 認可材料のポートの宣言が71件あり、形は約8種類。ポリシーの値の載せ方は3通り。上限や真偽値を1つだけ返すポートが16件。ロールを選んで計算する処理が、`composition` と `platform` に48個手書きされている。Role の UseCase は、自分で評価している。使われていない評価セッション（`role/evaluation.ts`・`evaluation-memo.ts`）が残っている。ユーザーが見つからないとき、`readActor` の13実装が 500 になる。名前が `readActor` でない同じ役割の実装にも、500 になるものが少なくとも2つある（`platform/database/poll-recommendation.ts` の `readAccessFacts`、`platform/database/reversi-matchmaking.ts` の `actor`） | #772（関数、ポートの形、評価セッションの削除）。ロールの材料のユーザーに「移行済みかどうか」を足し、材料を読んだ後にユーザーの行をもう一度読んでいる4ファイル（`channel-management`・`flash`・`gallery`・`note-personal-state`）の二度読みを無くすのも #772。ユーザーの行だけを読む関数は作らない（2026-12-22 決定。共通の関数1つにまとまった。6.6）。ユーザーが見つからないときの扱いは、機能の PR が、共通の関数に替えるときに揃える（認証の失敗に変わるのは、`platform/database` の13実装と、`composition` の5ファイル・6か所。`chat-rooms-http.ts` の `readMoved` を含む。名前の違う上の2実装も対象にする。関数の名前に頼らずに数え直す）。チャットルームの作成は、ロールの材料を読んだ後に `readMoved` で同じユーザーをもう一度読んでいる。材料に移行済みが入った後は、`readMoved` を無くす（chat の PR） |
| 5.10 | — | `isModerator: false` の固定が27か所（`3aeba0cad0` で28か所。ほかに、`modules/role/privileges.ts` の1か所は、評価の結果なので固定に数えない）。UseCase が、認可へ渡す直前に `false` を書くのが5ファイル（`antenna/read.ts`・`page/write.ts`・`note-draft/public.ts`・`user-pins/public.ts`・`note/list-role-timelines.ts`） | 機能の PR が、呼び出し元を読む共通の関数（6.6）に替えて消す。ロールの材料は、使うときに初めて読むので、ロールを使わない操作の読み取りは1回のまま。残りが無いことは Z09 で確かめる |

### 入力・時刻・エラー・監査

| 決まり | まだ無いもの | 今の状態 | 課題 |
| --- | --- | --- | --- |
| 5.11 | `modules/access` の、入力のスキーマの断片。文字列で届いた入力の型（`TextInput`）と、その変換 | 検証器（Ajv）の生成が3つある。ID の形式の手書きが118回、空の入力が21か所、ID を1つだけ受ける入力が約36か所。GET の型変換は、4つの定義が `getQueryTypes` に項目の型を宣言し、共通ルータが、UseCase の認可より前に行う。charts の5本は手書き | 断片と、検証器の生成を1つにするのは #776（Ajv の生成だけでなく、形式の登録も1つにする）。検証を UseCase へ移すのは #775。ページングの断片も `modules/access` に置く（F35）。`notes/create` の専用の検証器も寄せる（第4章の作業表 4.4）。GET の型変換を検証器へ移すのは F73 |
| 5.12 | 共通ルータが渡す基準時刻 | 時刻の渡し方が8通りある。複数の形が並ぶ `modules` のファイルが40。`modules` で `Date.now()` を呼ぶ箇所が1件（`user-list/public.ts`） | #775（`src` 約50ファイル、テスト約7ファイル。時計の名前の統一が約100か所。`now()`・`currentTime()` などを `clock` に揃える。ジョブと後処理の時計のポートも含める。2026-12-22 決定）。`now: number` で受け取る既存の78ファイルは、受け取り方を変えない。`Date.now()` の1件は、#778 が検査を入れる前に直す。トランザクションの中で、DB から読んだ材料で、ロールやポリシーを判定している箇所（develop `3aeba0cad0`）: 行のロックの後に判定するのは3つ（Page の削除は `modules/page/write.ts` が時計のポートを読む。ピン留めの上限は `platform/database/user-pins.ts` が、ユーザー webhook の上限は `platform/database/user-webhook-management.ts` と `composition/user-webhook-http.ts` が、材料を読んだ後に時計を読む）。ロックの前に判定するのは、role の4操作（作成・削除・更新・割り当ての解除。`evaluation.atMs` が、材料を読んだ後に、時計を読んで固定する）。この7つは、#775 が、引数の `now` に替えない（5.12）。Page の削除を除く6か所は、UseCase が、判定を呼ぶ直前に時計を読んで、値で渡す形に替える（role は段階1、ピン留めは user-pins、ユーザー webhook は user-webhook の PR。アダプタの中の `currentTime()` と、`evaluation.atMs` を無くす） |
| 5.13 | — | エラークラス68個のうち、31個が code・ID・文言を持つ。理由のコードを持つクラスのプロパティの名前は、`code` が多い（コンストラクタの引数が `code` のクラスは、`3aeba0cad0` で29個。共通の認可エラーは `reason`）。`modules` にあるエラーの ID は170個・42ファイル。種別を code の文字列から決める処理が15ファイル。`DiagnosticError` は `platform` にある。普通の `Error` と `AggregateError` で作る想定外の失敗は、ログにクラスの名前しか残らない | #775。理由のコードを持つクラスは、プロパティの名前を `reason` に揃える。理由の文字列は、今の文字列のままでよい（応答の code と同じでも構わない。5.13）。`http` の表は、応答の code を自分で書く（4.5）。code・ID・文言を持つ31クラスを参照するのは、`modules` 43ファイル、`http` 13、`composition` 23、テスト6。レート制限は、17ファイル・18か所（`composition` に14か所、`http` に4か所）に書かれた ID と文言、機能ごとの表の行、`composition` の自前のクラス5個を消す（`src` 約28ファイル、テスト約3ファイル）。認証結果の受け渡しの書き換えは、`src` 約12ファイル。`DiagnosticError` を `application` へ移すのは、#778 の最初の作業（エラーコードの文字列とログの形は変えない）。想定外の失敗を `DiagnosticError` に替えるのは、共有のファイルは F72、機能のファイルは各機能の PR |
| 5.14 | 監査の、1つの形のポート | 監査のポートの形が8種類あり、宣言は21ファイルにある。待たずに書く35種を起動する場所が3通り（`composition` 28種、モジュールの中6種、後の処理の経路1種）。残りの5種（Role の作成・更新・削除・割り当ての解除、ページの削除）は、保存と同じトランザクションの中で待つ。記録の時刻を決める位置も3通り | #775。5種は、role の段階1と page の PR が、待たない形に替える（2026-12-22 決定） |

### 整形とページング

| 決まり | まだ無いもの | 今の状態 | 課題 |
| --- | --- | --- | --- |
| 5.15 | ユーザーの表示を組み立てる、`modules` の純粋な関数 | Role の整形は `http/role-response.ts` にある。`platform/database/note-authors.ts` の `readNoteAuthors` は、DB を読みながら表示を組み立てている（15ファイルが使う）。`composition` が整形を呼ぶファイルが16。ほかに、`composition/admin-users-http.ts` が、`http/role-response.ts` の整形を呼ぶ（5.2 の行） | Role は #775。`readNoteAuthors` は #777。`composition` の16ファイルは #771（`posting-notifications.ts` だけ #768）。整形済みの値を返す既存のポートは、2種類ある。値の全体が整形済みのものが14（`page` の `pack`・`packMany`、`reversi` の `setup.pack`・`play.pack`・`users`・`game`、`invite` の `loadUsers`、`drive` の更新の `pack`、`stream` の `repack`、`note` の `created-events` の `render`、`note-draft` の `render`、`user-pins` の `readResponse`、`search` の `readLite`、`MiDetailedUserReader`）。材料の中に、整形済みの値を含むものが、`page`・`flash`・`gallery`・`clip`・`channel`・`reversi` の `load`、`bubble-game` の `ranking`、`drive` の `preload`、ノートの `readMaterials`。どちらも、材料を返すポートに替え、整形を `modules` で呼ぶ（2026-12-22 決定）。直すのは、それぞれの機能の PR。Page は F64。`MiDetailedUserReader` は、使う6つの機能の分もまとめて、user-detail の PR。ユーザーの表示の整形の関数を置くのは F63。`unknown` か `Record<string, unknown>` を返しているのは、`modules/reversi/setup.ts`・`play.ts` の `pack`、`modules/reversi/matchmaking.ts` の `users` と `game`、`modules/invite/public.ts` の `loadUsers`（`ReadonlyMap<string, unknown>`）、`modules/drive/file-update.ts` の `pack`、`modules/stream/channel.ts` の `repack`、`modules/note/created-events.ts` の `render`（develop `3aeba0cad0`。全件は数えていない。整形済みの値かどうかは、着手のときに確かめる）。直すのは、それぞれの機能の PR。Page の `pack` は、5.16 の行。相手に届く内容のうち、`modules` の外で決めているもの（develop `3aeba0cad0`）: stream のイベントの名前を `composition` が書くのは5ファイル（`announcements-http.ts`・`drive-file-update-http.ts`・`favorite-achievements.ts`・`posting-notifications.ts`・`registry-http.ts`）。内部イベントは、第6章の作業表の 6.11 の行。数えたのは、発行するイベントの名前を、実行のときに選んでいるファイル（型の注釈に名前がある `channel-follow.ts` は含めていない）。`platform/posting-stream.ts` は、アンテナとロールのタイムラインの `'note'`、`'deleted'` と日時を含む本体、`'pollVoted'` の名前を書く（`pollVoted` の本体は、`modules/note/poll-vote.ts` が作っている）。webhook の本文とヘッダは、`platform/job-queue` の2ファイルが書く。メールの HTML の枠と差出人は、`platform/email/deliver.ts` が作る。`@context` を `http` で足しているのは4ファイル（`activitypub-outbox-api.ts`・`activitypub-notes-api.ts`・`activitypub-emoji-api.ts`・`activitypub-actor-api.ts` の公開鍵の応答）。ほかのサーバーへ送る Activity を、`modules/federation` の後処理の外で作っているのは3か所（リモートの投票は `platform/poll-vote-effects.ts`、投稿の削除は `composition/note-routes.ts`、通報の転送は `modules/abuse-reports/public.ts`）。`modules/stream` の7ファイル（`connection.ts`・`registry.ts`・`selection.ts`・`hashtag.ts`・`timelines.ts`・`collections.ts`・`reversi.ts`）は、発行先の名前の文字列を比べている。直すのは、それぞれの機能の PR（アンテナとロールのタイムラインの `'note'` は note の段階1、`deleted` は note の段階3、`pollVoted` の名前は note の段階4、Activity の3か所は、note の段階4、note の段階3、abuse-reports、`modules/stream` と包みを解く側は stream、webhook は system-webhook と user-webhook、メールは account-email、`@context` は federation の段階3・段階4・段階5）。`modules/stream/reversi.ts` は、reversi の段階1も変えるが、発行先の名前の比較を直すのは、後の stream の PR。名前と本体、発行先の名前、包みの文字列は、変えない |
| 5.16 | — | `platform/database/drive-files.ts` のフォルダの一覧が、ループの中で読みながら整形している（drive の段階1が直す）。`modules/page/read.ts` の `pack` は、読み取りの UseCase の中にあり、書き込み（`write.ts`）と一覧（`lists.ts`）の UseCase に、`Promise<unknown>` を返すポートとして渡されている。中で、内容の書き戻しを、待たずに始めている。一覧は `packMany`（`Promise<unknown[]>`）で受け取る。`renderPage` は、ID から作成日時を求める関数を、ポートの型で受け取っている。`platform/database/pages.ts` の `load` は、ファイルを整形した後に、いいねの有無を読む。ユーザーの詳細表示も、ピン留めの Page を、`composition/user-detail.ts` から `pages.pack` で整形している | Page の内容の変換と書き戻しは、F60 が、`platform/database` の読み取りへ移す。`pack` と `packMany` は、page の PR が、共通の手続きに直す。`renderPage` には、作成日時を値で渡す。`load` は、材料を型のまま返す。一覧は、全件の材料を読み切ってから整形する。`renderPage` と `load` を直すのは F64。ユーザーの詳細表示の経路は、user-detail の PR が直す。ほかに、一覧の途中で読んでいるものが5つある（`3aeba0cad0`）。`modules/clip/read.ts`（100件ごとに、読む・整形するを繰り返す）、`modules/channel/follow.ts`（1件ごと）、`modules/abuse-reports/public.ts`・`modules/user-mute/list.ts`・`modules/audit/read.ts`（まとめて読んだ結果に無いユーザーを、整形の途中で1件ずつ読み直す）。それぞれの機能の PR が、読み取りを先に済ませる形に直す（後ろの3つは、足りないユーザーの読み直しを、行の整形の前に済ませる。ポートが整形済みの値を返すことは、user-detail の PR まで残る）。件数の区切り、並び順、失敗の返り方は、変えない。整形に失敗する行があるときに、応答かログが変わる経路が見つかったら、直す前に、取りまとめ役へ出す。`composition/user-pins-http.ts` の `appendBatch` も、分けた組ごとに、読む・整形するを繰り返している。F65 が直す（5.16 の、ノートを読む上限）。公開する Note と Activity は、federation の段階3・段階4が直す。#777 |
| 5.17 | `modules/pagination`。入力の断片。日付と ID を片側ずつ変換する関数 | ページングは `modules/shared/pagination.ts` にある。入力のスキーマの手書きが `modules` の21ファイルと `http` の3ファイル。日付から ID への変換の手書きが3か所。ID を作るポートの名前が3通り | モジュールにするのは #773。`modules/pagination/public.ts` を入口にし、移し終えたら `modules/shared` を無くす（import 55か所: `modules` 44、`platform` 9、テスト2）。変換の関数と、名前の統一は #776。断片は `modules/access` に置く（5.11）。`platform/database` の3ファイル（`ad-admin.ts`・`flash-lists.ts`・`gallery-lists.ts`）が呼ぶ `planPagination` は、機能の PR が UseCase の側へ移す。カーソルを含む入力の全体を、範囲と一緒にポートへ渡している箇所が、少なくとも8モジュールにある（`modules/note/list-notes.ts`・`modules/note/related-notes.ts`、`modules/abuse-reports/public.ts`、`modules/audit/read.ts`、`modules/emoji/admin.ts`、`modules/drive/list-usage.ts`、`modules/channel/catalog.ts`、`modules/clip/read.ts`）。機能の PR が、範囲とカーソルの4項目を除いた条件だけを渡す形にし、ポートの型からも外す。日付と ID を片側ずつ変換する関数（本家のタイムライン系の型。本家でこの型を使うエンドポイントは19本あり、後の移植でも使う）を、2つ目の関数として `modules/pagination` に作り、手書きの3か所（ローカルタイムライン、`antennas/notes`、`chat/rooms/owned`）を置き換える。ID を作るポートの名前（`ports.idFromDate`・引数の `idFromDate`・`ports.newId`）は、`idFromDate` に揃える |

### モジュールの境界

| 決まり | まだ無いもの | 今の状態 | 課題 |
| --- | --- | --- | --- |
| 5.18 | — | 違反は0件 | — |
| 5.19 | `ad`・`chat`・`reversi` の `public.ts` | 実装を持つ `public.ts` が46枚。別の入口（`*-public.ts`）が3ファイル。外から一度も使われていない公開名が92 | #773。別の入口の3ファイル（`drive/files-public.ts`・`gallery/lists-public.ts`・`flash/lists-public.ts`）は無くし、`public.ts` に並べる。#772 で評価セッションに関わる公開名が消え、#768 で `modules` へ移す手順が移した先の `public.ts` に加わる。#773 は、この増減を含めて確かめる |
| 5.20 | — | `public.ts` を通さない import が、`src` に165本（`platform` 60、`composition` 44、`http` 14、モジュールの間47）。自分の `public.ts` の import が32行（22ファイル・16モジュール） | 165本のうち160本と、自分の `public.ts` の import は #773。`drive/attached-notes.ts` と `audit/read.ts` への直接の import 5行（`composition` 2、`http` 1、`platform` 2）は、#774 が循環を解いてから消す |
| 5.21 | — | 値の import の循環が1つ（`note` → `federation` → `drive` → `note`）。型を含めると、6モジュールが1つの循環になる。ファイル単位では、型を含めて5組 | #774（ファイル単位は3つ。共有する型を1つのファイルへ移して解く。`federation` の `remote-actor.ts` と `remote-user.ts` は、`Account`・`ResolvedUser` などを一緒に移す。`note` の `create-contract.ts` と `antenna-plan.ts` は、型の位置の `import('…')`。`platform/job-queue` の `business-jobs.ts` と `runtime.ts` は、`BusinessQueueName` を移す）。`note-draft` の循環は #773、`composition` と `platform` にまたがる循環は #768 で消える |
| 5.22 | — | `federation` → `note`、`access` → `role` は0件。`drive` → `note` は `drive/attached-notes.ts` | #774（全体の進め方の F75 が、`attached-notes.ts` を `note` へ移し、`note/public.ts` に並べる。移したファイルが使う `DriveFileError` を `drive/public.ts` に並べる。書き換える import は `src` の3か所とテスト1ファイル） |
| 5.23 | ノートの言葉を置く葉のモジュール。`hashtag` から分けた `hashtag-catalog` | 本文のないリノートの判定が、4か所に写されている。`audit` は `audit/read.ts` があるので、葉になっていない | ノートの言葉は #776。業務の値を受け取る4か所の判定（`federation/note-activity.ts`・`note/create-note.ts`・`note/public-timelines.ts`・`platform/database/note-notifications.ts`）を、葉の関数1つにする。判定を自分では書かずに、既存の `isPureRenote` を import している側（`note-draft/validate.ts`・`note/delete-note.ts`・`federation/note-deletion.ts`・`composition/published-activity.ts`）の import も、葉のモジュールへつなぎ替える。これとは別に、応答の形を受け取る `stream/policy.ts` の判定を、同じ葉の別の関数にする。検索用の文字の正規化5か所は、`hashtag` の `normalizeHashtag` に寄せる。`hashtag` は、言葉（`public.ts` の正規化と、`composition` から移す型）だけの葉にし、一覧の操作（`catalog.ts`）を `hashtag-catalog` へ分ける（hashtag の PR。2026-12-22 決定。`test/unit/hashtag-catalog.test.ts` も、合わせて置き場か import を直す）。`audit/read.ts` を新しいモジュールへ移すのは #774（書き換える import は、`src` の2か所とテスト1ファイル）。`pagination` は #773。引用や返信の判定が要るようになったら、ノートの言葉の葉へ足す。見ている人によって結果が変わる判定（タイムラインの `isReply` など）は、`note` に残す |
| 5.24 | — | 違反は0件 | —（検査は #778。例外なしで入る） |
| 5.25 | — | 期限の切れたミュートを消す手順が、`composition` の3ファイル（`expired-mutings-job.ts`・`user-mute.ts`・`channel-mute.ts`）にある。ほかの定期ジョブは、決まりのとおり | user-mute の PR（下の「直すときに守ること」） |

基準形の Role（`modules/role`）も、5.9（自分で評価している、評価セッション）、5.14（監査を、トランザクションの中で待つ）、5.15（整形が `http` にある）で、ほかの機能と形が違う。どれも直す。

## 直すときに守ること

決まっている、作業の制約。ほかの章の作業表に書いたものは、繰り返さない。

- 期限の切れたミュートを消すジョブの手順を、`modules/maintenance` へ移すとき（5.25。2026-12-23 決定。user-mute の PR）。
  - 順は、ユーザーの側を消す、消したユーザーのキャッシュの更新を始める、時刻を読み直す、チャンネルの側を消す、更新を始める、始めた更新をすべて待つ。途中で削除が失敗したときも、始めた更新を待ってから、失敗を返す。
  - 更新のポートは、失敗をログに書き、呼び出し元へ失敗を返さない。更新の失敗でも、ログを書く処理の失敗でも、ジョブを失敗させない。ログの名前は今と同じで、ユーザーの側が `user-mute.cache-refresh-failed`、チャンネルの側が `channel-mute.follow-up-failed`（`channel-mute.cache-failed` は、通知で始まる更新の失敗に使う、別の名前）。項目は `error`。同じユーザーの更新は、側ごとに1回だけ。
  - ユーザーの側の「期限の切れた行を読む、消す、更新が要るユーザーの ID を返す」は、`platform/database/user-mute.ts` の1つの関数にまとめる。消すのは、期限が基準の時刻より前の行だけ（同時刻の行と、期限の無い行は残す）。クエリの順は変えない。消す行が無ければ、今と同じく、DELETE を出さない。
  - 直すテスト: `test/unit/composition/queue-workers.test.ts` の偽の資源は `dataSource` が空なので、ジョブの組み立てを差し替えるか、偽物を足す。`test/integration/expired-mutings.test.ts` の、失敗のログを数えるテストは、ジョブの組み立てが使う logger にも、失敗を集める logger を渡す。`test/unit/user-mute.test.ts` の、終了のときに期限切れの削除を待つテストは、受け付けた操作（`execute`）を待つ確認に替え、削除と更新を待つ確認は、`modules/maintenance` の新しい unit テストへ移す。`test/integration/user-mute.test.ts` の、期限の切れた行を消す確認は、移した後のジョブの処理を呼ぶ形に替える。
- 応答を変えない。「移行済み」「権限不足」を共通のエラーへ寄せるときは、エラーの ID と文言が今と変わらないことを、機能ごとに確かめる（#772）。#772 で変えてよいのは、全体の進め方の「挙動を変えると決めた箇所」の #772 の行に書いたことだけ。
- 認可の窓口に替えるとき、レート制限を消費する順（ユーザーの行を読んだ後、凍結の判定より前）、Redis のキー、係数の求め方を変えない。`test/unit/external-resources-composition.test.ts` が、凍結済みの利用者にも先に制限を適用することと、ロールの材料を1回だけ読むことを確かめている（#772）。
- 認可の窓口を呼ぶ `access.authorize` の `await` を忘れない。戻り値を使わない操作では、型エラーにならない（5.6 の検査）。
- UseCase の形の書き換え（#775）は、エラー・時刻・認証結果の書き換えとファイルが重なる。同じ機能の書き換えは、まとめて行う。
- 待たずに書く監査の、失敗のログの名前と、書き始める時点（同期か、1マイクロタスク後か）は、今と同じものを機能ごとに指定する。`notes/delete` の監査は、作者の照会に失敗した場合は書かない、という境界を保つ（#775）。
- トランザクションの中で待っている監査の5種（Role の4種とページの削除）を、待たない形に替えるとき（5.14）:
  - 失敗のログの名前は、今は無い（500 になるだけ）。`role.audit-failed`（監査の種類とロールの ID）と、`page.audit-failed`（ページの ID）にする。書き始める時点は「すぐ」（6.12。本家と同じ）。
  - 期待値が変わるテスト（監査の失敗で、変更も戻ることの確認）: `test/integration` の `role-crud.test.ts`・`role-audit.test.ts`・`role-acceptance.test.ts`・`role-unassign.test.ts`・`role-update.test.ts`・`page-write.test.ts`。`role-acceptance.test.ts` の、確定の直後に強制終了する確認は、保存と、期限での回復だけを残し、監査の確認を外す。`role-application.test.ts` の、通知の時点で監査が読めることと、監査の ID が更新と同じ時刻であることの確認も、外す。
  - 監査の失敗を起こすテストは、失敗の仕掛け（制約、トリガー）を外す前に、追跡の完了を待つ。そのうえで、変更が残ること、成功の応答、監査が無いこと、失敗のログを確かめる。監査を書かないこと（期限切れの解除、件数の更新に失敗したページの削除）を確かめるテストも、追跡の完了を待ってから数える。
  - 応答の直後に監査を読むテストは、追跡の完了を待つ形に替える（上のほかに、`role-http.test.ts`・`role-publish-timeout.test.ts`・`http-app.test.ts`）。unit は、Role の `update-role`・`role-update-transactions`・`crud-source`・`unassign-source`。
  - 直す文書（どれも、置き換えた日付と理由を書く）: `packages/backend-next/README.md` の Role HTTP API の節、`docs/superpowers/specs` の `2026-10-16-role-policy-update-design.md`・`2026-10-17-role-compatibility-contract.md`・`2026-10-15-misskey-backend-redesign-design.md`・`2026-11-09-backend-next-application-foundation-design.md` の、監査を同時に確定させるという記述。UF-001（`ModerationLogService.md`）の「新実装での扱い」。UF-002（`PageService.md` の「新実装での扱い」と、`docs/backend-next/upstream-findings/README.md` の表の行。page の PR が直す）は、「監査は、削除が確定した後に、待たずに始める。取り消された削除の監査は残らない。監査を書けないときも、削除は取り消さず、失敗をログに書く」という内容にする。
  - 互換性の記録（`docs/superpowers/compatibility`）は、書き換えない（10.7）。
- worker のジョブが、自分の `Set` に覚えている処理（5.5。2026-12-22 決定）。`{ process, idle }` の戻り値と `idle` を無くし、操作の名前を付けた処理のメソッドだけを持つ値を返す（5.3）。
  - 定期ジョブの後始末（`daily-cleanup` の3つ、`retention` の過去の行の更新）は、ジョブの中で待つ。始める順と、時刻を読む位置は変えない。始めた処理の失敗は、1件ずつ受け止めて、今と同じログに書き、ジョブは失敗させない。待つのは、ジョブの最後。途中で失敗したときも、始めた分を待ってから、元の失敗を返す。
  - 配送の後の記録（連合への配送、webhook 2つ）は、待たないまま、追跡に登録する。連合先の記録の分け方は、次の項。webhook の状態の更新は、書き込み1つなので、「待たずに始める」ポートを1回呼ぶ。失敗のログの名前と項目は変えない（`deliver.instance-update-failed`、`system-webhook.status-update-failed`、`webhook.status-update-failed`）。
  - 始める時点（6.12）: 配送に失敗した後の連合先の記録と、ユーザーの webhook は「すぐ」、システムの webhook は「1マイクロタスクの後」で、今と同じ。配送に成功した後の連合先の記録は、今の `process.nextTick` を「次のタスク」に替える。ジョブの結果を返した後に始まる、という本家の順は変わらない。追跡への登録は、始まる時点ではなく、呼んだ時点で行う。
  - 連合先の記録は、次の3つを、別々に始めて、別々に追跡に登録する。1つにまとめると、失敗のログが1件だけになる。どれも、失敗のログに使う宛先（`to`）を、値に含める。
    - 配送に失敗した後の、不通の記録（`modules/federation` の後処理の UseCase）: 渡す値は、宛先、ホスト、相手のサーバーが無くなったか。連合先の行は、後処理が読む。不通の開始の記録と、7日経過の判定に使う時刻は、行を読んだ後に、時計のポートで読む（5.3）。不通の記録と、配送の停止は、今と同じく、順に書く。
    - 配送に成功した後の、不通の解除（書き込み1つなので、「待たずに始める」ポート）: 渡す値は、連合先の ID と、変更の内容。変更の内容は、配送の前に読んだ行から、配送の処理が、純粋な関数で作る。台帳を読み直さない。変更が無ければ呼ばない。
    - 配送に成功した後の、メタデータの取得（後処理の UseCase）: 渡す値は、連合先の ID とホスト。取得するかの設定は、後処理が読む（配送の間に変わった設定が効く）。
    - 成功の後の2つは、この順で始める。連合先の行が無ければ、どちらも始めない。
  - `composition/queue-workers.ts` の `drains` は、機能の PR が、自分の分を消す。空になった `drains` と、`platform/job-queue/runtime.ts` の `closedWorkerQueues` は、Z03 が消す。
  - 期待値が変わるテスト: `test/processes/daily-cleanup.test.ts` と `test/processes/retention.test.ts`（後始末を止めている間に、ジョブが完了になることの確認。止めている間は、ジョブが終わらず、プロセスも終了しないことの確認に替える。`retention.test.ts` の、止めている間に worker の接続が消えることの確認も外す）、`test/integration/system-webhook-delivery.test.ts`（worker の停止の関数が、状態の更新を待つことの確認。資源の組の追跡が、更新を止めている間は終わらないことの確認に替える。失敗のログも、追跡を待ってから確かめる）、`test/unit/maintenance/daily-cleanup.test.ts`（本家と同じ期待を当てている。完了の時点だけを分ける）、`test/unit/retention.test.ts`、`test/unit/composition/queue-workers.test.ts` と `test/unit/worker-startup.test.ts`（閉じたキューの分だけを待つことの確認）。`closedWorkerQueues` を確かめている `test/unit/job-queue/runtime.test.ts` と `test/integration/business-job-runtime.test.ts` は、Z03 が直す。
  - 待ち方だけが変わるテスト（`idle` を、追跡を待つ形か、ジョブを待つだけの形に替える）: `test/unit/federation/deliver-job.test.ts`（`process.nextTick` を1回待っている2か所も、`setImmediate` に替える。順の期待値は変えない）、`test/unit/job-queue` の `system-webhook.test.ts`・`user-webhook.test.ts`、`test/integration` の `daily-cleanup.test.ts`・`retention.test.ts`・`deliver-processor.test.ts`・`deliver-queue.test.ts`・`user-webhook.test.ts`・`instance-metadata.test.ts`・`poll-vote.test.ts`・`meta-cache.test.ts`。`test/integration/user-webhook-test-delivery.test.ts` は、`idle` を呼ばずに、worker の停止が状態の更新を待つことに頼っている。行を読む前に、追跡を待つ形にする。
- `queue/admin.ts` の追跡は、queue の PR が、資源の組の追跡へ移す（#775）。キューの接続を、資源の組のものに替えるのと、同じ PR で行う（第3章の作業表「終了の順」）。
- 入力の断片に置き換えるとき、項目の並びと `limit` の既定値（10・30・5）を変えない（#776）。
- 重複は、応答と挙動を変えない範囲でまとめる。写しの間の違いが本家に由来するものは、そのまま残す（#776）。
- 小さい重複をまとめる基準は、「同じ意味の写しで、違いが偶然か、引数1つで表せるもの」（#776）。写しの数では決めない（2か所でも、片方だけを直し忘れる困りごとは同じ）。
  - まとめるもの（かっこの中は、書いてある行）: 定期ジョブの処理器の枠（6.15）。Redis の必須の接続の生成と解放（6.9）。メモリと Redis の両方に値を持つキャッシュ（6.11）。入力のスキーマの断片（5.11）。stream のノートの絞り込み（`modules/stream` の5か所。同じモジュールの `selection.ts` の関数を使う）。クエリ文字列の解釈（4.12）。エラーの変換の枠（4.5）。「資格を確かめ、事実を読み、判定する」の3行と、制限の定義と、未ログインの呼び出しを IP で制限する手書き（5.6、4.7。認可の窓口と共通ルータにまとめる）。JOIN したリノートを反応の取得元にする写像（4か所。`note` の関数1つに寄せる）。`composition/flash-http.ts` の `ipRateActor`（別の機能の10ファイルが import している。`platform` の共有の場所へ移す）。webhook の試験用のユーザー（`modules/system-webhook/delivery.ts` と `modules/user-webhook/test-delivery.ts`。12項目の値が同じ。`modules/user-lite` の関数1つにする）。ハッシュタグに追加する SQL（`platform/database/note-hashtags.ts` と `platform/database/user-hashtags.ts`。違いは、列の名前が `mentioned` と `attached` のどちらで始まるかだけ。引数で受け取る、`platform/database` の関数1つにする。外すときの更新は、`user-hashtags.ts` だけにあるので、そのまま）。リモートユーザーの登録の手順（`modules/note/create-note.ts` と `composition/user-detail.ts`。取得、登録、重なったときの引き直し、登録の後の手順。`modules/federation` の共通の手続き1つにする。トランザクションを開いて登録する処理は、呼ぶ UseCase が関数で渡す。5.1）。
  - 残すもの: Flash とギャラリーの双子（6組。名前を揃えて比べても、3〜4割の行が違う）。Redis の一括実行の結果の扱い（14か所。失敗の扱いが意図して違う。承認済みの差異を含む）。適用済みの migration の重複。
- 本家と同じ形で外へ出す行の、出力の形を変えない。型に足りない列は、型に足す（#777）。
- リバーシの対局のキャッシュは、対局者の行を入れない形に変わる。キャッシュから読んだときは、対局者を ID から DB で読み直す。本家は、キャッシュに対局者の行が無ければ ID から読み直すので、同じキャッシュを読める見込み。本家のプロセスがこの形を読めることを、実装のときに確かめる（#777）。
- `public.ts` の中身を別のファイルへ移すと、行の履歴が引き継がれにくい。中身を変えずに移すだけの commit と、直す commit を分ける（PR は、今と同じく merge commit で統合するので、分けた commit が残る。#773）。
- 想定外の失敗を `DiagnosticError` に替えるとき（5.13）。
  - `3aeba0cad0` で、`src` の `new Error(` は122か所。このうち約59か所は、本家と同じ文言なので、替えない。残りの約63か所と、`new AggregateError(` の26か所を替える。本家と同じ文言かは、本家の固定の commit の、同じ場面で確かめる。
  - ほかに、`new` を付けない `throw Error(` が20か所・16ファイルある（`modules` 11か所、`platform` 9か所）。同じ基準で、替えるかを決める。`game not found` の4か所は、本家に同じ文言があるので、同じ場面かを確かめる。`platform/actor-emoji-cache.ts` の1か所は F72、残りは、そのファイルを扱う機能の PR が直す。
  - 替えないもの: `modules/role/policies.ts` の `new TypeError(` の3か所（本家の実行時の例外に合わせている）、`http/browser-control-api.ts` の1か所（すぐ下の `catch` が 400 にする）、`modules/federation/remote-actor.ts` の、受け取った例外を作り直す2か所。
  - イベント名、投げる時点、開始や完了を待つ順は変えない。
  - 文言を比べている箇所は、一緒に直す（`NOTE_READ_BUDGET` の3か所は、F65 で上限ごと無くなる）。`AggregateError` のクラスや、閉じた後の呼び出しの文言を見ているテストも、同じ PR で直す。
  - `composition/queue-workers.ts` の、`AggregateError` の `cause` をたどる処理は、ライブラリが投げるものを扱うので残す。
- 本家が、1回読んだ時刻を、判定と記録の両方に使っている操作（投票など）は、使い回す範囲を変えない（5.12）。該当の操作は、機能の PR が、本家の固定の commit で確かめて、PR の説明に書く。
- 本文のないリノートの判定をまとめる先は、`federation` より下に置く。`note` に置くと、値の循環になる（#774）。
- 評価セッションを消すとき、`role/evaluation.ts` のセッション（`openSession`・`getEffectivePolicies`・`getPrivileges`・`RoleFactsReader`・`createAttemptEvaluation`）と `evaluation-memo.ts` に加えて、Role の UseCase にある `evaluation.invalidate(...)` の呼び出しと、`role/public.ts` の関わる公開名も消す。`RoleFactsReader` を使っている型（`platform/role-material-cache.ts`）は置き換える。セッション自体を試すテスト（`../test/unit/role/evaluation.test.ts`・`evaluation-memo.test.ts` など）は消し、`evaluation` を引数に渡すほかの Role のテスト（十数ファイル）は、引数の形を直す。README の「実効ポリシーは操作内の RoleEvaluation だけでメモ化する」などの記述も、実態に合わせる（#772）。

## 検査の時期

| 決まり | 走り始める時期 | `modules` の既存の違反の扱い |
| --- | --- | --- |
| `layers.allow`、`bannedPackages`、`entity` | #785 の直後 | 違反は0件。例外なしで入る |
| 名指しの向き（`federation` → `note` の操作、`access` → `role`、`drive` → `note`） | #785 の直後 | `federation` → `note` と `access` → `role` は、違反が0件。`drive` → `note` は、今の2行（`drive/attached-notes.ts:6,10`）を例外の一覧に登録し、#774 が消す |
| 引数なしの `new Date()`、`Math.random()` | #785 の直後 | 違反は0件 |
| `Date.now()` | #785 の直後 | 違反の1件を、#778 が検査を入れる前に直す。例外には載せない |
| `publicEntry` | #785 の直後 | 今の違反を例外の一覧に登録する。消すのは #773。`drive/attached-notes.ts` と `audit/read.ts` への5行だけ、#774 |
| `cycles` | #785 の直後 | 今の循環を例外の一覧に登録する。消すのは #774（一部は #773・#768） |
| Entity の値の流れ | #785 の直後 | ファイルごとの件数を例外に登録する。消すのは #777 |
| 葉のモジュール | それぞれの葉ができたとき（`pagination` は #773、`audit` は #774、ノートの言葉と `hashtag` は #776） | 例外なしで入る |
| 認可の待ち忘れ | 窓口ができたとき（F42） | 例外なしで入る。今の同期の形は、別の名前になっているので（F44）、対象にならない |
| `codeShape.errorIds`（`modules` の分） | F74 | 今の違反（42ファイル・170件）を例外の一覧に登録する。消すのは、各機能の PR |
| `codeShape.rateLimit` | F74 | 今の違反（2ファイル・2件）を例外の一覧に登録する。消すのは、各機能の PR |
| `codeShape.env` | F71 | 例外なしで入る。今の違反は、F70 と F71 が消す |

## 別の章に書くこと

第5章を書く中で出てきた、ほかの章の決まり。

- 第6章「platform/database」:
  - アダプタは、すべて業務の型に写して返す。本家と同じ形で外へ出す行の写しには、Entity の列をすべて写していることの型検査を付ける（#777）。
  - 設定の行から、機能ごとの設定の型へ変換する関数は `platform` に置く（#777）。
  - `platform` は、材料を業務の型で返す。整形の関数を呼ばず、自分で形を組み立てない（#777）。
  - ページングの範囲をクエリの条件にする関数を1つ置く。形が違う箇所は残す（#776）。
  - 呼び出し元の行を読み、`role()` を返す関数（#772）。ユーザーが見つからないときは、認証の失敗を投げる。
  - ユーザーの表示の材料を読む関数を、1つにする。ノートを読む土台（5段の JOIN、見えるノートの条件）をまとめる（#776）。
  - Entity と `typeorm` を import してよいのは、`platform/database` の中だけ（#778）。
- 第6章「接続・追跡・キュー」: 監査を待たずに書くポートの実装。失敗のログ、書き始める時点の指定の仕方（#775）。
- 第7章: `DiagnosticError`、`Logger` の型、`TransactionRunner` は `application` に置く。`modules` は `config` を import しない。
- 第8章: 自分のモジュールの unit テストは、モジュールの中として扱う。`public.ts` に並べるのは、外のテストが使う名前まで（#779）。

## 未決のこと（第5章に関わるもの）

記号は、ほかの章の作業表と重ならないよう、F から始める。

- **F-1**: （済み）ジョブと stream の処理は、今の形を決まりにした。ジョブの処理は、型の付いた入力を1つ受け取る（無ければ引数なし）。検証は処理器の枠が行い、時刻は時計のポートで読む。stream は、チャンネルの定義の形。時計のポートの名前は `clock` に揃える（5.12。2026-12-22 に改めた）。2026-12-23 に、引数の形の例外を無くした（5.3）。お知らせの保管のジョブは、2引数をやめて、入力を1つの値で受け取る（announcement の PR）。進捗を伝えるポートの受け取り方は、例外ではなく決まりにした（`clean-remote-notes` のコードは、この決まりのとおり）。同じ日に、どのジョブも入力を検証し、壊れていたら、やり直さずに失敗で終えると決めた（6.15）。webhook の配送の手順は `modules` へ移し（6.15）、stream の処理は、発行先の名前ではなく、流れの種類と ID で受け取る形にする（5.15）。
- **F-2**: 実装時に決めること（Issue に「実装時に決める」とあるもの）。
  - （済み）ポリシーの値は、`role()` が返す値に載せる（5.9。2026-12-22 決定）。
  - 新しいモジュールの名前。ノートの言葉（候補 `note-kind`）、監査ログの一覧（候補 `moderation-logs`）、`note` を使う連合の処理を置くモジュール（#776・#774・#777）。
  - 関数の名前の検索にかからない評価（`platform/database/role-timelines.ts`）を、#772 の対象に入れるか。`role-show.ts` の `readUserRoles` は、role の段階2が消す（第6章の作業表）。`platform/database/note-authors.ts` のバッジの計算は、F63 が `modules/user-lite` へ移す。
- **C-4**: （済み）レート制限は、認可の窓口の中で消費する（5.8。2026-12-22 決定）。
- **C-5**: （済み）ノートの返信先とリノート元を読む上限は、1件ごとの64段だけにする（5.16。2026-12-22 決定）。直すのは F65。
- 申し送り #780・#781・#784 は、閉じた（2026-12-17）。作業は、それぞれ #772、#775、#778 と #768 に残る。
