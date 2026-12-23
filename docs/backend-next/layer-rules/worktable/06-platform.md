# 作業表（第6章 `platform` の分）

前提と、行を消す条件は、第3章の作業表と同じ。パスは、特に書かない限り `packages/backend-next/src/` からの相対。数は `develop` の `428651dfa0` のもの。

## 決まりごとの、今の状態と直す課題

### `platform/database`

| 決まり | まだ無いもの | 今の状態 | 課題 |
| --- | --- | --- | --- |
| 6.1 | — | `platform/database` の外で Entity か `typeorm` を import するのは、`composition` の27ファイルと、`platform` の直下の6ファイル（`connect-resources.ts`・`meta-cache.ts`・`actor-emoji-cache.ts`・`instance-ledger.ts`・`user-keypair.ts`・`admin-server-info.ts`） | `composition` は #771（一部は #768 と #772。`chat-rooms-http.ts` の `readMoved` の分は、第3章の作業表 3.19）。`connect-resources.ts` は #768。残りの5ファイルは #777。DB を操作している4ファイル（`actor-emoji-cache.ts`・`instance-ledger.ts`・`user-keypair.ts`・`admin-server-info.ts`）は、DB を読む・書く部分を `platform/database` へ分け、部品はその関数を受け取る形にする。`instance-ledger.ts`（INSERT と UPDATE）と `user-keypair.ts`（UPDATE）は、書き込みも移す（federation の段階2。同じ PR で、キャッシュを共通の部品に載せ替える。6.11 の行）。`admin-server-info.ts` はキャッシュではないが、同じく DB の部分を分ける。`meta-cache.ts` は、読む関数をすでに引数で受け取っているので、`MiMeta` の型への依存だけを無くす |
| 6.20 | — | `platform/database` の直下の135ファイルのうち、80の名前が、モジュール名で始まる。残りの55のうち、1つのモジュールのためのものが、36ある（例: `local-outbox.ts`・`local-featured.ts`・`remote-users.ts` は federation、`featured-notes.ts`・`public-timelines.ts`・`related-notes.ts` は note、`admin-emojis.ts`・`public-emojis.ts` は emoji、`user-search.ts` は search、`remote-note-cleanup.ts` は maintenance。`3aeba0cad0` で、import と結線をたどって数えた）。80の側にも、使うモジュールと名前が合わないものがある: `channel-timeline.ts` は note、`note-search.ts` は search、`note-chart-counts.ts` は chart、`note-activity.ts` は federation、`note-drafts.ts` は note-draft（今の名前は、`note` に一致する）。ほかの PR が手順を移した後に合わなくなるもの: `role-timelines.ts`（note の段階1）と `drive-attached-notes.ts`（F75。改名は drive の段階2）は、note。ディレクトリの中にあるアダプタが3つ（`chart/cleanup.ts`・`chart/store.ts`・`notification/persistence.ts`） | 使うモジュールの機能の PR が、中身を書き直さないファイルも含めて、改名する（例: `public-stats.ts` は stats、`reset-test-storage.ts` は test-controls、`user-chart-counts.ts` と `note-chart-counts.ts` は chart）。段階に分ける機能は、そのファイルを最後に変える段階で行い、どの段階も変えないファイルは、その機能の最後の段階で行う（例: `accepted-relays.ts` と `delivery-recipients.ts` は、どの段階も変えなければ、federation の段階6）。土台の PR は改名しない。ディレクトリの中の3つは、直下へ移す。`chart/cleanup.ts` と `chart/store.ts` は、chart の PR が、`chart-cleanup.ts` と `chart-store.ts` にする。`notification/persistence.ts` は、note・note-personal-state・notification の3つが使うので、モジュール名で始める対象ではない。notification の PR が、内容を表す名前（`notification-persistence.ts`）で直下へ移す。`poll-ended.ts` も、投稿の後の通知が使う間は、対象ではない。改名だけの PR は作らない |
| 6.2 | Entity の値の流れを調べるテスト | Entity の行が業務コードへ渡る箇所が約138（`platform/database` 115、`composition` 19、`connect-resources.ts` 4）。ポートの戻り値に行を含むファイルが53。`RETURNING *` の結果を使うのが7件・5ファイル（`raw` の値をキャストする形が6件。キャストを書かずに展開して返す形が1件で、`reversi-setup.ts:26`）。キャストする6件のうち、`chat-rooms.ts` と `role-update.ts` は、キャストした後に、列を業務の型へ写している | 写すのは #777（`RETURNING *` の5ファイルは F66）。すでにある写しは保ち、行をそのまま返している箇所だけを直す。対象には、`platform` の直下でキャッシュが Entity を持つ箇所（`meta-cache`・`avatar-decoration-cache`・`system-webhook-cache` など）と、`composition` が中継している箇所も含む。`RETURNING *` の5ファイルは、`note-drafts.ts`・`user-webhook-management.ts`・`chat-rooms.ts`・`role-update.ts`（この4つがキャストの6件）と `reversi-setup.ts`。テストと、`RETURNING *` の行の検査は #778（7件を例外の一覧に登録する。展開の形は `.raw as` の検索では見つからないので、規則を書くときに含める） |
| 6.3 | 列をすべて写していることの型検査。足りない列を足した業務の型 | 行の全体を、監査ログ・内部イベント・Redis のキャッシュ・アンテナの stream へ出している。型に無い列がある（アンテナの条件式、告知の3列、公開絵文字の3列など）。リバーシの対局のキャッシュ（`reversi:game:cache:<id>`）には、対局者の行も入っている | #777。リバーシのキャッシュは、対局の列だけを入れる形に変える。キャッシュから読んだときは、対局者を ID から DB で読み直す（第5章の作業表「直すときに守ること」） |
| 6.4 | 機能ごとの設定の型と、変換の関数（`toFederationPolicy` などは既にある） | 設定の行の全体が、ポートへ渡る箇所が12。毎回 DB を読む `readMeta` を33ファイルが、キャッシュを32ファイル（`composition` 29、`processes` 2、`platform` 1）が使う | 型と変換は #777（F46）。DB から読んでいる箇所を、キャッシュから読む形に替えるのは #789（各機能の PR。下の「直すときに守ること」） |
| 6.5 | ユーザーの表示を作る、`modules/user-lite` の関数（F63）。材料を型で返す、共通の読み取り（F36） | 整形の関数を直接呼ぶのが9ファイル・10か所（`renderDriveFile` は `database/pages.ts`・`gallery.ts`・`gallery-lists.ts`・`note-files.ts`・`drive-file-update.ts`、`renderDriveFolder` は `drive-files.ts`、`renderNote` は `streaming.ts`、`renderPinnedNotes` は `user-detail.ts`、`renderVote` は `poll-vote-effects.ts`）。形を自分で組み立てるのは `database/note-authors.ts`（15ファイルが使う）。応答に入る URL を作る `publicFileUrl` の呼び出しが5ファイル（`channel-management.ts`・`channel-catalog.ts`・`channel-mute-list.ts`・`user-feeds.ts`・`note-activity.ts`）。リアクションの名前を整えるのが `streaming.ts`。`composition` が、`modules` の整形を呼ぶファイルが16（どれも `3aeba0cad0`） | #777 と #771。どれも、材料を返す形に替え、整形を `modules` で呼ぶ。直すのは、それぞれの機能の PR（`posting-notifications.ts` は note の段階1、`renderVote` は note の段階4）。`note-state-read.ts` の `mergeReactions` は、読む絵文字を決めるための計算なので、残してよい |
| 6.6 | 呼び出し元の行を読み、`role()` を返す共通の関数。同じ型で渡せる、ロールの材料の2つの読み方。複数のユーザーの割り当てをまとめて読む口 | `readActor` の実装が `platform/database` に25ある。ロールまで読むものが7、ユーザーの行だけを読むものが18（返す項目の組が6通り）。ユーザーが見つからないとき、13実装が 500 になる（名前が `readActor` でない同じ役割の実装が、ほかに少なくとも2つある。第5章の作業表 5.9）。DB の経路とキャッシュの経路は、結果の形が違う。| 関数と、読み方の型は #772（F43）。25の実装を、この関数に替えるのは、機能の PR。材料のユーザーに「移行済みかどうか」を足し、DB の経路とキャッシュの経路の両方に反映するのも #772（第5章の作業表 5.9）。キャッシュへの切り替えは #789（各機能の PR）。#789 の作業は、下の「直すときに守ること」 |
| 6.7 | — | トランザクションの中でロールの材料を読むのは、6か所（ロールの管理が3か所: 作成と削除 `database/role-crud.ts:20`、更新 `database/role-update.ts:41`、割り当ての解除 `database/role-unassign.ts:17`。ほかに、ピン留めの上限 `database/user-pins.ts:52`、ページの削除 `database/page-write.ts:92`、Webhook の上限 `composition/user-webhook-http.ts:31`） | #772 が、同じ関数をトランザクションの接続で作る形にする |
| 6.18 | `RETURNING` の行を Entity の形に直す共通の関数（F66） | トランザクションの外で、書いた行を読み直すのは33か所（作成18、更新15。`3aeba0cad0`）。プライマリを指定しているのは、作成の4か所だけ。`RETURNING` を使うのは、`platform/database` に7件と、`platform/instance-ledger.ts` に1件。対象の箇所は、下の「書いた行を読み直す箇所」 | それぞれの機能の PR |
| 6.8 | ページングの条件を付ける関数。ノートを読む土台の関数（置き場は `database/note-query-filters.ts`）。ユーザーの表示の材料と、ノートの材料を読む関数 | ページングの条件の手書きが23ファイル・25か所。5段の JOIN が7ファイル、見えるノートの条件が3ファイル、作者の絵文字の解決が12ファイルに書かれている。JOIN の結果を業務の値に直す写像が4ファイルにある | #776。ページングの関数は、列の名前と `PaginationPlan` と件数を受け取り、並び順・件数・`sinceId`／`untilId` の条件を付ける（本家の `makePaginationQuery` にあたる）。形が違う箇所（絵文字の管理の一覧の並べ替え、ページのおすすめの順など）は、今のまま残す。範囲は UseCase が決めて渡す（5.17）。カーソルの4項目は、アダプタへ渡さない（渡している箇所は、第5章の作業表 5.17）。`database/ad-admin.ts:27`・`flash-lists.ts:22`・`gallery-lists.ts:24` は、アダプタの中で `planPagination` を呼んでいるので、それぞれの機能の PR が、UseCase の側へ移す。写像は、既存の `prepareJoinedNotePage` に含める。`local-outbox.ts` は、ページングの条件を `PaginationPlan` を受け取る形に揃え、JOIN は残す。機能ごとの条件（ミュート、凍結したユーザーを含めるか、チャンネルの絞り込みなど）は、各ファイルに残す |

### 接続と解放、Redis

| 決まり | まだ無いもの | 今の状態 | 課題 |
| --- | --- | --- | --- |
| 6.9 | 組み立てを外した、接続だけの関数。接続を失ったかを外から確かめる手段。Redis の必須の接続を作る共通の関数 | `connect-resources.ts`（631行）が、接続と一緒に機能を組み立て、`composition` の19ファイルを import する。Redis の接続の生成と解放が、このファイルに4回、`streaming-server.ts` に1回書かれている | 組み立てを `composition` へ移すのは #768。Redis の接続の関数は #776（関数と `connect-resources.ts` の4回は F38、`streaming-server.ts` の1回は stream の PR） |
| 6.10 | 解放の宣言の漏れを型エラーにする仕組み | 第3章の作業表 3.16 | #768 |
| 6.11 | 内部イベントの名前と本体の型（`platform` に1つ）。どのタイムラインかを表す値の型と、キーにする関数。メモリと Redis の両方に値を持つキャッシュの、共通の部品 | Redis を使うファイルが、`platform` の直下に24、`platform/database` に18ある。直下の24のうち、DB も操作している4ファイルは決まりに合っていない（6.1 の行）。`connect-resources.ts` も、DB と Redis の両方を操作している（#768 が分ける）。`health.ts` は、Redis の `ping` と並べて、渡された接続で `SELECT 1` を実行している。接続の確認を `platform/database` の関数に分け、`health.ts` が `ping()` の形で受け取るように直すのは #768（`health` を作る行を `composition` へ移すとき。`test/unit/health.test.ts` の偽物も直す）。`composition` にも、コマンドを直接呼ぶファイルが6ある。どのタイムラインかは、文字列の名前で渡している。型は `string` で、`modules/note` の4ファイル（`timeline-plan.ts`・`public-timelines.ts`・`channel-timeline.ts`・`list-role-timelines.ts`）が作っている。`composition` の4ファイル（`antenna-read-http.ts`・`list-role-timelines-http.ts`・`posting-antennas.ts`・`posting-role-timelines.ts`）と `platform/database/local-outbox.ts` は、名前か、`list:` を付けたキーを、自分で書いている（`3aeba0cad0` で数えた）。内部イベントは、名前と本体の型の宣言が無い（`platform/internal-events.ts` の `InternalEvent` は `type: string`）。名前を、`modules` の7ファイル（`antenna/public.ts`・`avatar-decoration/admin.ts`・`channel/follow.ts`・`channel-mute/public.ts`・`role/crud.ts`・`system-webhook/public.ts`・`user-webhook/public.ts`）と、`composition` の4ファイル（`antenna-read-http.ts`・`default-role-policies.ts`・`role-unassign.ts`・`test-controls-http.ts`。型の注釈に名前がある `channel-follow.ts` は含めていない）が書く。`platform/system-webhook-cache.ts` は、名前を `modules/system-webhook/public.ts` から import している。ほかに、ロール専用の通知（`role-definitions-changed`）の名前と本体を、`modules/role` の `crud.ts` と `update-role.ts` が書き、`update-contract.ts` が型を宣言している。受け取る処理は、すべて `platform` にある（`3aeba0cad0` で数えた）。メモリと Redis の両方に値を持つキャッシュは、同じ手順を6ファイルが別々に書いている（`user-mute-cache.ts`・`push-subscription-cache.ts`・`channel-relation-cache.ts`・`instance-ledger.ts`・`user-keypair.ts`・`note-antennas.ts` のフォローの一覧） | 内部イベントの型の宣言と、受け取る側を型に合わせるのは、全体の進め方の F59。`modules` と `composition` が書いている名前は、そのファイルを扱う機能の PR（role の段階1と段階3、antenna、avatar-decoration、system-webhook、user-webhook、channel、channel-mute、test-controls）が、変更の種類ごとのポートと、`platform` の出す関数に替える。名前、本体、ポートを呼ぶ位置、完了を待つかどうかは、変えない。`composition` の6ファイルは #771。直下の4ファイルは #777（6.1 の行）。どのタイムラインかを、種類と ID の値で渡す形に替えるのは、全体の進め方の F58。`posting-antennas.ts` と `posting-role-timelines.ts` は、F58 が、値を渡す形に直す。値を作る場所が `composition` から `modules` へ移るのは、note の段階1が、この2ファイルを `modules/note` へ移すとき。それまでは、`composition` が値を作っていてよい。キーを自分で書いている3か所は、機能の PR が、`platform` の `timelineKey` を使う形に直す（`antenna-read-http.ts` は antenna、`list-role-timelines-http.ts` は note の段階6、`local-outbox.ts` は federation の段階4）。守ることは、下の「直すときに守ること」。共通の部品を作り、通知を受ける2つ（`channel-relation-cache.ts` と `note-antennas.ts`）を載せ替えるのは、全体の進め方の F69。残りは、user-mute、push-registration、federation の段階2（台帳と鍵）の PR。守ることは、下の「直すときに守ること」 |
| 6.17 | 購読が切れたときに値を捨てる処理（5つのキャッシュのうち4つ） | 購読を使うのは7か所。値を捨てて DB から読む形は、`system-webhook-cache.ts` と `user-webhooks.ts` の2つだけ。この2つも、切れている間に始めて、つながり直した後に終わった読み取りの値を、メモリに入れる。`role-materials.ts` は、値を捨てて、読み取りを失敗させる（読み取りの途中で購読の状態が変わったときと、発行用の接続が切れているときも失敗する）。`meta-cache.ts`・`avatar-decoration-cache.ts`・`channel-relation-cache.ts`・`note-antennas.ts` は、何もしない。`note-antennas.ts` は、閉じた後の呼び出しも拒否しない。この5つの読み取り元は、プライマリを指定していない。読み取りの途中で変更の通知を受けても、読んだ値を覚えるのは、`meta-cache.ts`・`avatar-decoration-cache.ts`・`channel-relation-cache.ts`・`note-antennas.ts`（一覧と、フォローの一覧）。アンテナの一覧は、作成の通知で、同じ ID が二重に入ることがある | 全体の進め方の F61（`channel-relation-cache.ts` と、`note-antennas.ts` のフォローの一覧の分は、F69 の部品の中に書く） |

### 追跡、ジョブキュー、層

| 決まり | まだ無いもの | 今の状態 | 課題 |
| --- | --- | --- | --- |
| 6.12 | 追跡の仕組み。待たずに起動するポートの、追跡を使う実装（作る課題は、第3章の作業表 3.24） | 共通の仕組みは無い。今の機能ごとの `idle` は、`while (pending.size > 0)` で待ち直している。`platform` の9ファイルと、キャッシュの中の3か所が、実行中の処理を自分で覚えている。`composition` は30ファイル、`modules` は4ファイル | 仕組みは #794（失敗のログを書く処理が例外を投げたときの扱いを1つに揃え、unit テストで確かめることを含む。起動元を止める処理を登録する口と、実行中の処理が無くなるまで待つ待ち方も、unit テストで確かめる）。`platform` の置き換えは #776（9ファイル: `announcement-publisher`・`drive-folder-publisher`・`note-post-save`・`note-post-delete`・`poll-vote-effects`・`database/reversi-read`・`database/reversi-matchmaking`・`api-ip-log`・`note-antennas`。それと、キャッシュの中の3か所: `channel-relation-cache.ts` のイベントからの更新、`meta-cache.ts` のタイマーからの取得、`search-index.ts` の設定の更新。呼び出し元が待つ部分は残す（`channel-relation-cache.ts` の分は、F69 が消す）。タイマーや購読が起動元の `meta-cache.ts`・`channel-relation-cache.ts`・`note-antennas.ts` は、`close` を「起動元を止める」と「解放する」に分け、前者を追跡に登録する）。`composition` は #771 と #768、`modules` は #775 |
| 6.13 | — | 対象にしないものは、キャッシュの8ファイル（`meta-cache`・`avatar-decoration-cache`・`actor-emoji-cache`・`channel-relation-cache`・`push-subscription-cache`・`system-webhook-cache`・`user-mute-cache`・`search-index` が、呼び出し元の待つ処理を覚えている部分）、閉じる手順と一体の5ファイル（`note-chart-flush`・`note-instance-counts`・`queue-stats`・`server-stats`・`streaming-server`）。ほかに、覚えずに待たずに起動している書き込みが6か所ある。終了のときに待たれていない。確かめたのは5か所: `user-keypair.ts:71`（変換した鍵の保存）、`instance-metadata.ts:35`（古いロックの削除）、`job-queue/clean-remote-notes.ts:37,40`（ジョブのログと進捗）、`database/chart/store.ts:57`（集計のロックの解放） | 対象にしないものは、今のまま残す。ただし、キャッシュの8ファイルのうち3つは、共通の部品に載せ替えるときに、呼び出し元の待つ処理を覚えるのをやめる（`channel-relation-cache` は F69、`user-mute-cache` と `push-subscription-cache` は、それぞれの機能の PR）。`push-subscription-cache` は、待たずに始める更新を追跡に登録する変更と、同じ PR で行う（下の「直すときに守ること」）。`search-index` は、値を覚えるキャッシュではなく、解放するものも無い。search の PR が、設定の更新を追跡へ移すときに、残りの `Set` と `close` を消す（索引への追加と削除を、呼び出し元が待つ形は残す）。worker のジョブが、自分の `Set` に覚えている処理（webhook の2ファイルと、`modules` の4ファイル）は、第5章の作業表 5.5。6か所は #776: 鍵の保存と古いロックの削除は、その場で待ち、失敗は今と同じログに書く。失敗しても、呼び出し元は失敗させない。古い形式の鍵を初めて読むときだけ、保存を待つ分、読み取りが遅くなる（全体の進め方の「挙動を変えると決めた箇所」）。ジョブのログと進捗は、アダプタが覚えて、ジョブの終わりにまとめて待つ（`modules/maintenance` のポートは同期のまま）。集計のロックの解放は、今のまま待たない（`test/integration/note-charts.test.ts` が確かめている）。残りの1か所は、実装のときに洗い出し、同じ基準で扱う。待てるなら待つ。待つと、テストが確かめている挙動が変わる場合だけ、理由を書いて残す（6か所は、はじめの集計の数。2026-12-20 の点検でも、6か所目は特定できなかった。実装のときにも見つからなければ、5か所として閉じる） |
| 6.14 | 追跡の、起動元を止める処理を登録する口。資源の解放の「起動元を止める → 追跡を待つ → 解放する」の順 | 終了の順は、今の形で守られている。部品ごとに、`close` が「起動元を止めて、自分の分を待つ」を持ち、全体の順は、部品の登録の順で決まる。キュー管理の操作は、`composition/queue-http.ts` が、接続を閉じる直前に待つ | 口は #794。タイマーや購読が起動元の3つの部品は #776。キュー管理の操作の待ちは、queue の PR が消す。#768 で、一部の部品を閉じる順が変わる（全体の進め方の「挙動を変えると決めた箇所」）。待たずに起動した処理が終わってからジョブキューを閉じる順は保つ |
| 6.15 | 定期ジョブをまとめて登録する関数。処理器の枠の関数 | 定期ジョブの登録は `connect-resources.ts:340-353` が BullMQ を直接呼ぶ。`platform/queue-stats.ts` も、BullMQ の `QueueEvents` を直接作っている。ファイルごと `platform/job-queue/queue-stats.ts` へ移すのは #776（処理の中身と閉じる手順は変えない。import を書き換えるのは、移すファイル自身の相対 import 4本と、移動元を参照するファイル（今は `composition/queue-http.ts`。下の「直すときに守ること」のとおり、統計を開く処理を移した後は `processes/http.ts`）、テストの3ファイル: `../test/integration/queue-stats.test.ts`、`../test/unit/stream/queue-stats.test.ts`・`stats-channels.test.ts`）。処理器の枠が6ファイルに（5つは、行の単位で同じ）、失敗のログ（`job.failed`）の枠が11ファイルに書かれている。`job-queue/business-jobs.ts` と `runtime.ts` が、型で互いを参照している | 登録の関数は #768。枠は #776: `platform/job-queue` に枠の関数を1つ置き、入力の検証と、開始・完了・失敗のログを受け持たせる。失敗のログの枠がある11ファイルも、同じ関数を使う。枠を使う形に替えるのは、定期ジョブの6ファイルが F39、ほかの5ファイル（`announcement-archive.ts`・`deliver.ts`・`ended-poll-notification.ts`・`system-webhook.ts`・`user-webhook.ts`）が、その機能の PR。`clean-remote-notes.ts` の、結果を載せた完了のログ（`remote-notes.cleaned`）と、開始のログを書かないことは、変えない。壊れた入力の扱いは、下の「直すときに守ること」。型の循環は #774。ジョブの手順が `platform/job-queue` にあるのは、webhook の配送の2ファイル（`system-webhook.ts`・`user-webhook.ts`。送信、状態の記録、再試行するかの判断）。`modules` へ移すのは、system-webhook と user-webhook の機能の PR（ほかのファイルに手順が無いかは、確かめていない） |
| 6.16 | — | `platform` から `composition` への import が19行（`connect-resources.ts` の1ファイル）。`platform` から `http` への import が1行。`modules` を `public.ts` を通さずに import するのが60本 | #768、#778（最初の検査の前に直す）、#773（60本のうち58本。`database/drive-attached-notes.ts` と `database/moderation-log.ts` の2本は #774） |

## 直すときに守ること

決まっている、作業の制約。ほかの章の作業表に書いたものは、繰り返さない。

- 追跡へ置き換えるとき、失敗のログのイベント名と項目の並び、処理を始める時点を変えない（例外は、連合への配送に成功した後の記録だけ。第5章の作業表「直すときに守ること」）。`note-post-save` は「次のタスク」で始める（#776）。
- `note-post-delete` の `close` は、閉じた後も受付を止めない。テストがこれを前提にしているので、置き換えた後も止めない（#776）。
- テストが `resources.notePostSave.idle()` などを88回（26ファイル）呼んでいる。待つ先を、追跡の `idle` に書き換える（#776）。
- Redis の接続を共通の関数にするとき、切断のときに報告するエラーコードが変わらないことを確かめる（既定の設定では、主接続とタイムライン用の接続が同じなので）。共通にするのは、基本の設定、エラーのログ、終了を待つ解放、接続の確認の4つ。用途の違う接続（`internal-events.ts`・`connect-check.ts`・`job-queue/handoff.ts`）は対象にしない（#776）。
- 絵文字の URL の解決は、手書きの12ファイルと、ノートの本文・リアクション（`database/note-reader.ts`、`database/note-state-read.ts`）を、絵文字のキャッシュから読む形に替える（6.8）。キャッシュの読み方を直すのは F62、使う側を替えるのは各機能の PR。クエリの回数を数えている `test/integration/reversi-read.test.ts` は、2回目からは絵文字を DB から読まない期待に替える（reversi の PR）。アダプタを直接作っているテスト（`flash-lists`・`gallery-lists`・`post-insert-read` など）には、絵文字の読み取りの偽物を渡す。件数の多い絵文字を参照する `test/integration/note-drafts.test.ts` は、通ったままにする。
- ノートを読む土台をまとめるとき、JOIN の別名を `author` 系に揃える。`packJoinedNotePage` の全体は共通にしない（#776）。
- 定期ジョブのイベント名を変えない（`daily-cleanup.completed` は、テストが確かめている）（#776）。
- 処理器の枠へ移すとき、今あるジョブの、ログを書く出来事、書く時点、試行回数の数え方を変えない（6.15。`platform/job-queue/worker-logging.ts` は、開始と完了を、キューのイベントで書いている）。
- 追跡へ置き換えるとき、失敗の伝わり方を変えない。追跡に渡す前の準備で起きる同期の例外が、今、呼び出し元へ返っているなら、返るままにする。同期の例外も追跡が受け取る形に替えるのは、呼び出し元の結果と、その後に始まる処理が変わらないと確かめられたときだけ（6.12）。例外は、リモートの投票、投稿の削除、通報の転送の、Activity を作る処理。後処理の中へ移すので、失敗は、追跡が受け取る形に変わる（全体の進め方の「挙動を変えると決めた箇所」）。
- 並べて始めた書き込みの待ち方（6.19。2026-12-22 決定）。`3aeba0cad0` で、失敗がそのまま返る書き込みは7か所。直すのは、それぞれの機能の PR。
  - 今、残りを誰も待っていない4か所は、`settleAll` に替える: `platform/user-webhooks.ts:63`（投入。user-webhook）、`modules/system-webhook/delivery.ts:46`（投入。system-webhook）、`modules/announcement/archive.ts:21`（保管の予約の復元。announcement）、`platform/job-queue/administration.ts:82`（ジョブの消去。queue）。
  - 今、専用の `Set` で残りを待っている2か所は、`settleAll` に替え、`Set` と待ち合わせを消す: `modules/chart/clean-charts.ts:43`（chart。`idle` と、`composition/queue-workers.ts` の登録も消す）、`modules/invite/admin.ts:48`（invite。`composition/admin-invites-http.ts` の、`insert` を覚える包みも消す。監査は、追跡へ移す）。
  - リモートの絵文字（`modules/federation/remote-emojis.ts:78`）は、今と同じ時点で失敗を返す。タグごとの処理を1件ずつ追跡に登録し、専用の `Set` を消す（federation の段階1）。失敗のログを、タグごとに全件書くことは、変えない。追跡には、`Promise.all` で待つ前に、起動済みの Promise を渡す（最初の失敗のログが、呼び出し元へ失敗が返るより先に書かれることを保つ）。ログを書く関数が例外を投げても、残りの待ちを止めない。`idle`・`close` を呼んでいる `test/unit/federation/remote-emojis.test.ts` と `test/integration/remote-user.test.ts` は、追跡を待つ形に替える（期待値は変えない）。
  - 期待値が変わるテスト: `test/unit/chart/clean-charts.test.ts`（片方の失敗の後、`idle` がもう片方を待つことの確認。`stops at pinned failed series` の末尾の `idle` の呼び出しも消す）と、`test/processes/chart-clean.test.ts`（片方が失敗してジョブが `failed` になった後の、終了の確認）。どちらも、もう片方が終わるまで、ジョブが終わらず、終了もしないことの確認に替える。
  - `Promise.all` を使わずに並べている書き込みで、残りを誰も待たないものは、`3aeba0cad0` には無い（`src` の全体を確かめた）。設定の行が無いときに作る `readMeta` を並べる4か所（`platform/database` の `note-drafts.ts:28`・`note-writer.ts:23`・`note-activity.ts:51`、`composition/user-search-http.ts:34`）は、次の読み取りが作り直すので、直さない。
  - 読み取りの `Promise.all` と、今 `settleAll` を使っている9か所は、変えない。このうち `platform/database/user-detail.ts` の122行と129行は、読み取りに見えるが、中で書き込む（引っ越し先のユーザーの登録、Page の書き戻し）ので、`Promise.all` に替えない。
- webhook の配送の手順を `modules` へ移すとき、次のものを変えない。送る内容（ヘッダと、本文の項目）。状態の更新を、ジョブの完了を待たせずに始めること。更新に使う時刻を読む位置。失敗のメッセージ。再試行する失敗と、しない失敗の分け方。ログのイベント名と項目。状態の更新は、「待たずに始める」ポートで頼む。失敗のログは、追跡に渡した関数が書く（5.5。第5章の作業表「直すときに守ること」）。入力の検証は、ユーザーの側にも足す（次の項）。
- 投票の終了の通知の、受信者ごとの失敗を、起きた時点で報告するとき（5.3。notification の PR）。
  - 報告のポートの実装は `platform` に置き、`writeWorkerLog` と同じく、ログを書く処理の例外を外へ出さない。報告が失敗しても、残りの受信者の処理を続ける。
  - 直すテスト: `../test/unit/notification/poll-ended.test.ts` の `failures` を見る2か所を、報告された受信者の ID の確認に替える。足すテスト: 1人目の通知の保存が失敗し、2人目のプロフィールの読み取りも失敗するとき、ジョブは失敗し、1人目の失敗は報告されていること。
- 壊れたジョブの入力を、やり直さずに失敗で終える形に揃えるとき（6.15。2026-12-23 決定）。
  - `UnrecoverableError` へ写す処理は、F39 が、枠の1か所に作る。定期ジョブ、告知のアーカイブ、投票の終了の通知は、今も1回しか試さないので、見える挙動は変わらない。変わるのは、連合への配送（federation の段階2）、ユーザー webhook（user-webhook）、システム webhook（system-webhook）。
  - ユーザー webhook の検証の関数は、`platform/job-queue/user-webhook.ts` に作る。確かめるのは、`webhookId`・`userId`・`to`・`secret`・`eventId`・`type` が文字列、`createdAt` が有限の数、`content` がオブジェクトであること。`type` は、今の一覧に絞らない（処理は、`type` を送る本文に写すだけで、種類で分岐しない。種類の一覧は、投入する側と、切り替えの検査が持つ）。`handoff-policy.ts` の `webhook()` は、この関数を使い、種類の一覧と、種類ごとの項目の確認だけを、自分の側に残す（切り替えの検査の結果は変えない）。
  - システム webhook は、`isSystemWebhookJob` を使い、合わなければ `INVALID_JOB_PAYLOAD` の `DiagnosticError` を投げる関数を、`platform/job-queue/system-webhook.ts` に作る。`handoff-policy.ts` の判定の結果は変えない。
  - 壊れた入力のときは、送信も、webhook の状態の更新もしない。
  - 直すテスト: 処理器が投げるエラーの `code` を見ている unit テスト（`../test/unit/job-queue` の `clean-charts`・`resync-charts`・`expired-mutings`・`clean-remote-notes`・`ended-poll-notification`・`deliver` と、`../test/unit/maintenance/daily-cleanup.test.ts`）は、`UnrecoverableError` で、文言が `INVALID_JOB_PAYLOAD` であることの確認に替える。検証の関数を直接呼ぶ確認と、ログの `code` の確認は、変えない。`../test/unit/job-queue/user-webhook.test.ts` の、壊れた入力で処理のエラーがそのまま返ることの確認は、処理が呼ばれないことの確認に替える。`../test/unit/job-queue/worker-logging-source.test.ts` の、ログの失敗が処理のエラーを変えないことの確認は、項目の欠けた入力を使っているので、ユーザー webhook の2ケースの入力を、正しい形に直す（期待値は変えない）。足すテスト: 連合への配送、ユーザー webhook、システム webhook で、壊れた入力のジョブが、1回で失敗になること。
- キュー管理の接続を、資源の組のものに替えるとき（3.3、6.15。2026-12-23 決定。queue の PR）。
  - 資源の組が開くキューは、今は6つ（`platform/job-queue/business-jobs.ts` の `queues`）。管理の対象の10（`modules/queue/contracts.ts` の `QUEUE_NAMES`）に揃える。足すのは `inbox`・`db`・`relationship`・`objectStorage`。名前の全部に対する表にして、足し忘れが型エラーになるようにする。
  - `platform/job-queue/administration.ts` から、接続、喪失の検知、`close` を消し、渡されたキューを操作する関数だけにする。資源の組に、その操作の口を載せる（今は、投入の関数だけを載せている）。`platform/job-queue/runtime.ts` の `queue()` が返す型に、操作で使うメソッドを足す。`composition/queue-http.ts` は、エンドポイントの配列を返すだけにする（3.5）。
  - キューの統計（`platform/queue-stats.ts`）は、件数を資源の組のキューから読み、イベントを受け取る接続（2本）だけを、今と同じく自分で開いて閉じる。閉じる時点は変えない。始めるのは、定期の処理を動かすときだけにする（7.6。本家と同じ条件。設定の値は F70 が足す）。始めないときは、2本の接続も開かず、履歴を求められても、サーバーの統計と同じく `undefined` を返す（空の配列を返さない。本家も、始めていなければ何も送らない）。`modules/stream/registry.ts` の `queueStats` も、`undefined` なら送らない形に直す。チャンネルの登録は残し、接続は今と同じく受け付ける。この条件は、`processes/http.ts` で見る。`QUEUE_ADMIN_REDIS_ENDED` は、この2本の喪失にだけ残る。統計を開く処理と、喪失を報告する処理は、`composition/queue-http.ts` から `processes/http.ts` へ移す。待ち受けや stream の開始に失敗したときも、統計を閉じる（今は `queues.close()` が閉じている）。
  - ジョブの一覧や詳細の応答は変えない。
  - `packages/backend-next/README.md` の「管理接続にも既存の無再接続方針を適用する」を、「管理の操作は、ジョブの投入と同じ接続を使う」に直す。
  - 直すテスト（確かめる内容は、書いてあるもののほかは変えない）:
    - `test/processes/queue-admin.test.ts`: 止める接続の見分け方と、エラーの名前。終了の後に接続が残らないことの確認は、管理用の接続の名前（`queue-admin:`）が無くなると、何も確かめずに通る。`redisForJobQueue.connectionName` にテスト専用の名前を設定し、その名前の接続が無いことの確認に替える（`test/processes/queue-runtime.test.ts` と同じ方法）。
    - `test/fixtures/queue-admin-http.mjs`: 起動の途中の失敗の起こし方。今は `Queue.prototype.waitUntilReady` を差し替えているが、資源の組のキューは、これを待たない。キューを用意する側（`BullMQQueueManager` の `getOrCreateQueue` か `ready`）を差し替え、`inbox` のときに失敗させる。
    - `test/integration/queue-stats.test.ts`: 接続が残らないことの確認は、上と同じ。`openQueueAdministration` を誤った認証で開く確認は消し、`openQueueStats` の分を残す。
    - `test/unit/job-queue/runtime.test.ts`・`test/integration/business-job-runtime.test.ts`: 用意するキューの名前と数、接続の増加（6から10へ）。
    - 関数の形だけを直すもの: `test/integration` の `queue-admin.test.ts`・`stats-channels.test.ts`・`queue-retention.test.ts`、`test/unit/queue/source-compat.test.ts`、`test/unit/http/queue-stats-porting.test.ts`、`test/unit/composition/http-app.test.ts`。
- 購読が切れている間と、読み取りの途中で通知を受けたときの、キャッシュの扱いを変えるのは、F61 だけ（6.17）。通知を受けたときの更新の仕方（捨てる、置き換える、一覧に当てる）は、キャッシュごとに、今のまま残す。例外は、アンテナの作成の通知だけ（同じ ID があれば置き換える。F61）。
- 途中で通知を受けた値を覚えない扱いを入れるとき（6.17。2026-12-23 決定。F61）。
  - F69 の部品に、ID ごとの番号を足す（F69 の時点の部品は、番号を持たず、今と同じ結果になる）。取り直し・書き換え・削除は、始まるときと、値を入れるときに、番号を進める。読み取りと取り直しは、始めたときの番号のままのときだけ、メモリと Redis に入れる。ふつうの読み取りどうしが重なったときのために、読み始めた順も値と一緒に覚え、後から始めた読み取りの値がもう入っていれば、入れない。先に始めた読み取りの値が入っているときは、後から始めた読み取りの値で置き換える。ふつうの読み取りどうしの、終わる順が逆になる場合と、ならない場合を、unit テストで確かめる。通知を受ける2ファイルは、通知を受けると、部品の取り直しか削除を呼ぶので、通知のための口を部品に足さなくてよい。
  - 値を入れるときにも進めるのは、取り直しの途中に始めた読み取りが、Redis の古い値を、取り直しの後でメモリに入れるのを防ぐため。この順は、unit テストで確かめる。
  - 番号は、部品の中の1つの通し番号から取り、同じ番号を2度使わない。ID ごとの番号を消してよいのは、その ID の処理が1つも動いていないときだけ（先に消すと、途中の読み取りの番号と、作り直した番号が一致しうる）。
  - ミュート、プッシュ通知の登録、連合先の台帳は、載せ替えたときから、自分のプロセスの取り直しか、後から始めた読み取りと重なった、先に始めた読み取りの値を覚えなくなる。
  - アンテナの一覧は、作成・更新・削除の通知を受けるたびに番号を進める。覚えている一覧があれば当て、無ければ当てない。
  - 期待値を変えるテスト: `test/unit/avatar-decoration/cache.test.ts` の、読んでいる途中で通知を受ける1本（もう一度読むようになる）。`test/unit/note/antennas.test.ts` の、最初の読み取りと通知が重なる1本と、作成の通知で同じ ID が二重に入ることを確かめる1本。`test/unit/internal-event-consumers.test.ts` の、読んでいる途中で通知を受ける1本のうち、アンテナの分（今の期待値のままでも通るので、2回目の読み取りが別の一覧を返す形にして、読み直した一覧になることを確かめる）。`test/unit/channel-mute.test.ts` の、遅れた取り直しが、削除の後に値を入れ直す1本。本家と結果を比べているものは、本家の側の観測を残し、違いとして分けて比べる。`test/unit/user-mute-cache.test.ts` の、遅れた取り直しの1本は、user-mute の PR が、同じように直す。
- どのタイムラインかを、種類と ID の値で渡す形に替えるとき（6.11。2026-12-23 決定。F58 と、キーを書いている3か所の PR）。
  - Redis のキー、入れる順、残す件数（ファイル付きは半分。端数もそのまま）、読む順は変えない。`timelineKey` の unit テストで、15種すべてのキーが、今と同じ文字列になることを確かめる。
  - `planNoteTimelines` の、名前を `:` で割って組み直す処理は、種類ごとに、ファイル付きの種類を対応させる形に替える（ファイル付きがあるのは、home、userList、user、local の4つ）。
  - アンテナ（`readList`・`removeCandidate`）と、ロール（`readRoleIds`）のポートは、1種類だけを扱うので、ID を受け取る今の形のまま残す。Outbox の `readTimelineIds` は、2種類を組み合わせて読むので、`modules/federation` が、値の並びで渡す形に替える（読む順は、`userTimeline`、`userTimelineWithReplies`）。
  - 名前の文字列で比べているテストは、同じ内容を値で比べる形に直す。Redis のキーを直接見ているテストは、期待するキーを変えない。例外は、`test/unit/note/timeline-cache.test.ts` の、Redis のコマンドの失敗を確かめる1本。15種に無い名前（`broken`・`healthy`）を使っているので、実在する2つの種類に替え、期待するキーも合わせる。
  - 確認用スクリプト `docs/superpowers/compatibility/note/timeline/reference-timeline.mjs` は、`planNoteTimelines` の結果を、本家の名前の文字列と比べているので、F58 の後は一致しなくなる。スクリプトは書き換えず、戻り値も、スクリプトに合わせて残さない（10.2）。F58 の前に1回実行して、結果を PR に書く。本家と同じ順、名前、件数であることは、`timeline-plan.test.ts` と、`timelineKey` の unit テストで確かめる。
- メモリと Redis の両方に値を持つキャッシュを、共通の部品に載せ替えるとき（6.11。2026-12-23 決定。F69、user-mute、push-registration、federation の段階2）。
  - 変えないもの: 名前、寿命、Redis に置く値の形。メモリに入れてから Redis に書く順（Redis への書き込みが失敗しても、メモリの値は残る）。Redis の失敗を、呼び出し元へ返すこと。寿命ちょうどまでは有効とすること。`null` を値として覚えること（連合先の台帳）。取り直しと削除を、呼ばれたその場で始めること（`test/unit/channel/follow.test.ts` が、イベントを受けた後、マイクロタスク2回以内に取り直しの値が入り、1回以内に Redis の値が消えることを確かめている。削除は、Redis の `del` を呼ぶまでに `await` を挟まない）。
  - メモリは、作った部品ごとに持つ。名前や接続ごとに共有しない（`test/integration/instance-metadata.test.ts` が確かめている）。時計は引数で受け取る。掃除の間隔は3分（今と同じ）。書き込みが止まると、期限の切れた値が、次の書き込みまでメモリに残る（返すことはない）。
  - F69 の後、通知を受ける2ファイルに残すもの: 購読の登録と解除、通知から始めた取り直しと削除の待ち合わせ（追跡へ移すのは #776）、`channel-relation-cache.ts` の閉じた後の拒否。アンテナの一覧（`definitions`）は、部品に入れない。
  - F61 が部品に足すのは、ID ごとの番号（上の項）と、購読の状態を受け取る、省略できる引数（`InternalEvents` の `available` と `generation`）と、切れたときと切れている間の扱い。`openNoteAntennas` は、キャッシュを作った後に購読の受け口を用意しているので、購読の状態を渡せる順に直す。
  - ミュートのキャッシュは、`userMuting`（`composition/user-mute.ts`）も更新を覚えて待っているので、キャッシュの側の待ち合わせを消しても、更新は、今と同じく待たれる。読み取り（`fetch`）を待つのは、呼び出し元だけになる（HTTP と stream の終了が、受け付けた処理の完了を待つ）。
  - プッシュ通知の登録の更新は、応答を待たせずに始まり、終了のときに待つのは、キャッシュの閉じる処理だけ。先に閉じる処理だけを消すと、終了と重なったときに、Redis に古い一覧が最大1時間残りうる。
  - 台帳は、本家と同じく、メモリにも行の全体を持ち、取り出した後に `InstanceFacts` へ写す（今は、写した後の8項目を持つ）。返す値は変わらない。使うメモリは増える。行が無いときの登録と、停止したホストの一覧は、部品の外に残す。登録の処理は、DB から自分で読んだ行を `set` で入れず、部品の取り直しで読む（今は、読んでから `set` で入れるので、その間に入った更新の行を、古い行で上書きしうる）。`set` に渡すのは、登録と更新の `RETURNING` の行だけ。そのために、部品の取り直しは、読んだ値を返す（本家は、何も返さない）。行が無いときは、取り直しが `null` を一度入れ、登録した行で置き換える（今と本家は、登録の前に `null` を入れない）。登録の処理は、`null` のキャッシュを使わずに DB を確かめるので、登録の結果は変わらない。これを避けるための引数や口を、部品に足さない。
  - テスト: 部品の unit テストは、本家の `RedisKVCache` を動かして結果を比べる（`test/unit/user-mute-cache.test.ts` の形）。ほかに、`null`、掃除、タイマーを作らないこと、部品ごとにメモリが独立していることを確かめる。
- #794 が行うのは、仕組みを作って unit テストを付けることと、`platform` の単純な1〜2ファイルを移すことまで。
- 追跡の仕組みに要件を足すときは、規約の 6.12〜6.14 に書く。作業が要るなら、この表の 6.12〜6.14 の行にも書く。
- #789 の作業。各機能の PR が、自分の機能の分を行う。既存の呼び出し（44ファイル・49か所）を、ファイルではなく、材料を読む箇所ごとに、トランザクションの中かで分ける（3.23）。外の箇所は、キャッシュを通す読み方へ切り替える。`admin/roles/list` の認可の `readFromPrimary`（`composition/role-crud.ts:22`）も、無くなる。
- `platform/database/role-show.ts` の `readUserRoles` は、`src` のどこからも呼ばれていない。role の段階2が消す。`test/integration/role-public.test.ts` の確認は、`modules/role` の関数を直接確かめる形に替える。
- #789 の作業のうち、サーバーの設定の分。`readMeta` を呼ぶ33ファイルを、その箇所を持つ機能の PR が、設定のキャッシュから読む形に替える（3.23、6.4）。残すのは、キャッシュが値を読む関数、トランザクションの中の読み取り、基本ポリシーを書き換える処理。作者とノートの読み取りは、F36 の新しい関数へ移る。
  - 資源の組み立ての中の読み取りは4か所（今は `platform/connect-resources.ts`。F55 の後は `composition/create-runtime.ts`）。URL のプレビューの設定は url-preview、ユーザーのタグの設定は federation の段階1、連合先の投稿の数と、投稿のハッシュタグの設定は note の段階1が替える。`readHashtagRankingSettings` は、note の段階1が消す。
  - 担当が紛れるもの（どれも `platform/database`）: `system-account.ts` は federation の段階2。`note-activity.ts` は federation の段階3。`note-timelines.ts` と `note-hashtags.ts` は note の段階1。`note-writer.ts` は note の段階3。`note-list.ts` は note の段階5。`channel-mute-list.ts` は channel-mute。`role-authorization-facts.ts` の今の関数は、最後に使わなくなった機能の PR が消す。
  - `readFromPrimary` の中は、トランザクションではない。ノートなどの行はプライマリから読むまま、設定とロールの材料はキャッシュから読む（投稿の配送、通知の描画、ピン留め、作成の応答）。
- #789 で変わるテスト。割り当てやロールの行を DB で直接変えて、直後の要求で効くことを確かめるテストは、準備を、API を使うか、キャッシュを捨てる形に替える。少なくとも、`test/integration/default-role-policies.test.ts`（割り当てを消した直後の 403、設定の行が無いときの作成）、`test/integration/note-delete.test.ts`（期限を書き換えた直後の拒否）、`test/integration/queue-admin.test.ts`（割り当てを消した直後と、条件付きのロール）、`test/integration/invites.test.ts`（ロールと割り当ての書き換え）。ほかにも、`antenna-management`・`drive-file-update`・`user-lists`・`note-translate`・`timeline-websocket` などが、行を直接書き換えている。`role` と `role_assignment` の行を直接変えるテストを検索して、機能の PR ごとに確かめる。`test/integration/role-crud-primary.test.ts` は、確かめる対象が無くなるので、キャッシュが値をプライマリから読むことのテストに替える。
- 設定の行を DB に直接書くテストは、書いた後に、キャッシュを取り直す（F46 が足す共通のヘルパを使う）。別のプロセスを使うテストは、プロセスの起動の前に書くか、`metaUpdated` を発行する（テスト環境では、5分ごとの取り直しが動かない）。準備を直す見込みがあるのは、多くて46ファイル（integration 36、processes 8、replication 2。`3aeba0cad0` で数えた）。読み方を切り替える機能の PR が、自分の機能の分を直す。
- クエリの回数を数えるテストと、設定やロールの読み取りを失敗させるテストも、読み方を切り替える機能の PR が直す。確かめたもの: `test/integration/user-detail.test.ts`（`meta`・`role`・`role_assignment` の回数と引数。user-detail）、`test/integration/note-hashtags.test.ts`（設定の読み取りの失敗。note の段階1が、設定を読む関数を差し替える形にする）、`test/integration/flash-lists.test.ts`・`gallery-lists.test.ts`・`note-show.test.ts`（1件と複数件のクエリの数の比較。測る前にキャッシュを温める）。
- 食い違っている文書は、その操作を切り替える機能の PR が直す。確かめたもの:
  - `docs/backend-next/posting-contract.md` の、投稿の削除の説明（note の段階3）と、ハッシュタグの設定の読み方（note の段階1）。
  - `packages/backend-next/README.md` の「Role材料キャッシュ」の「インスタンス設定は操作内で取得する」、`docs/superpowers/specs/2026-10-16-role-policy-update-design.md` の「ユーザー属性・基本ポリシー」の行、`docs/superpowers/specs/2026-11-15-meta-cache-design.md` の適用範囲の文（role の段階1）。
  - 今のコードとも違うもの: `packages/backend-next/README.md` の WebFinger の段落、`docs/backend-next/federation-base-contract.md` と `docs/backend-next/ap-delivery-handoff.md` の、配送ジョブが設定を毎回 DB から読むという行（federation の段階2）。

## 書いた行を読み直す箇所

6.18 の対象。`3aeba0cad0` のもの。パスだけのものは `platform/database` の中。それぞれの機能の PR が直す。

| 直し方 | 作成 | 更新 |
| --- | --- | --- |
| 書き込みの結果を返す | `flash.ts`、`invites.ts`、`page-write.ts`、`channel-management.ts`（この4つは、今、プライマリを指定している）、`gallery.ts`、`clip-management.ts`、`user-lists.ts`、`antenna-management.ts`、`ad-admin.ts`、`avatar-decoration-admin.ts`、`abuse-reports.ts`、`note-drafts.ts`、`poll-vote.ts`、`remote-emojis.ts`、`composition/announcements-http.ts`、`modules/emoji/admin-mutations.ts`、`reversi-matchmaking.ts`（対局のキャッシュから対局者の行を外した後） | `modules` の `gallery/public.ts`（行が無いときは、下の注意）・`clip/public.ts`・`user-list/public.ts`・`antenna/public.ts`・`channel/public.ts`・`federation/remote-emojis.ts`、`ad-admin.ts`、`avatar-decoration-admin.ts`、`composition/announcements-http.ts`、`drive-file-update.ts`、`modules/emoji/admin-mutations.ts` の3か所 |
| プライマリから読む | `platform/instance-ledger.ts`（すでに行があるとき） | `modules/note/create-note.ts` の2か所（リモートのユーザーを、URI で引き直す） |

- 作成は、`createQueryBuilder().insert().values(…).returning('*')`、更新は、`repository.update(条件, 値, { returning: '*' })` を使う（`repository.insert` には、`returning` の指定が無い）。
- 更新の結果が `null` のときは、今と同じく、想定外の失敗（500）にし、イベントも監査も出さない。gallery だけは、他人の投稿を指定した更新が、変えていない投稿を 200 で返す（本家と同じ。`test/integration/gallery.test.ts` が確かめている）ので、行が無いときに、ID だけで引き直す。
- トランザクションの中で、保存した後に読み直す3か所（`role-crud.ts`、`system-webhooks.ts` の2か所）も、書き込みの結果を返す形にする。基本ポリシーの更新（`default-role-policies.ts`）は、role の段階3が、キャッシュの取り直しに替える（6.4）。
- 上の表のほかに、書いた行を DB の条件や件数の中で読むもののうち、プライマリを指定していないのは、投票の後の配送（`platform/connect-resources.ts` の `readQuestionMaterials` のまわり。note の段階4）と、チャンネルの初投稿の判定（`note-post-save-counts.ts`。note の段階1）。
- 自分ではなく、ほかの操作が先に行を書いていたときの引き直しは、リモートのユーザーの登録が重なったとき（`modules/note/create-note.ts` と `composition/user-detail.ts`。federation の段階1）と、設定の行を作るとき（`meta.ts`。F61 が、読み取りと一緒にプライマリにする）。33か所には数えていない。
- 書いた後のキャッシュの作り直しのうち、プライマリを指定していないもの: チャンネルのミュートとフォロー（`channel-mute.ts`・`channel-follow.ts`）は F61、ユーザーのミュート（`user-mute.ts`）は user-mute、プッシュ通知の登録（`push-registration.ts`）は push-registration、ローカルの絵文字の一覧（`platform/actor-emoji-cache.ts`）は federation の段階2が直す。
- 読み直さず、書き込みに渡した値から応答や監査を作っている3か所（`modules/chat/rooms.ts`、`modules/drive/folders.ts`、`admin-emoji-mutations.ts`）も、書き込みの結果を使う形に揃える。
- 絵文字の一括の更新は、要求の ID の順と重複を保つ。`RETURNING` は、順を保証せず、重複した ID も1行しか返さないので、返った行を ID で引いて、並べ直す。無い ID があるときに失敗する位置は、変えない。
- 空の更新を TypeORM が拒む失敗は、今のまま残す。
- 読み直しの失敗か、読み先を確かめているテストは、書き方か期待値が変わる。確かめたもの（`test/integration`）: `flash.test.ts`、`gallery.test.ts`、`channel-management.test.ts`、`poll-vote.test.ts`、`remote-user.test.ts`、`page-write.test.ts`（挿入の直後に、別の更新が入る場合）、`drive-file-update.test.ts`、`invites.test.ts`、`admin-invites.test.ts`、`drive-folders.test.ts`（この3つは、`repository.insert` を差し替えて、保存を失敗させている）。unit は `note/poll-vote-source.test.ts`、`remote-emoji-resources.test.ts`、`federation/remote-emojis.test.ts`。レプリカを使う `test/replication/post-insert-read.test.ts` は、期待値を変えずに、更新の例を足す。更新の後の `find` を偽物で持つ unit テストも、ポートの形に合わせる。
- 本家に合わせて読み先を指定しないと書いた、互換性の記録（ファイルの更新、アンテナ、投票）は、書き換えない（10.7）。今の決まりは、6.18 が示す。

## 検査の時期

| 決まり | 走り始める時期 | `platform` の既存の違反の扱い |
| --- | --- | --- |
| `layers.allow`（`platform` → `composition`） | #785 の直後 | `connect-resources.ts` の19行を例外の一覧に登録する。消すのは #768 |
| `layers.allow`（`platform` → `http`） | #785 の直後 | 違反の1行を、#778 が検査を入れる前に直す。例外には載せない |
| `entity` | #785 の直後 | `platform` の直下の6ファイルを例外の一覧に登録する。消すのは #768 と #777 |
| 行のキャスト（`RETURNING *` の行をキャストや展開で返す書き方） | #785 の直後 | 今の7件（5ファイル）を例外の一覧に登録する。消すのは F66 |
| Entity の値の流れ | #785 の直後 | ファイルごとの件数を例外に登録する。消すのは #777 |
| `publicEntry` | #785 の直後 | 今の60本を例外の一覧に登録する。58本は #773、2本は #774 が消す |
| `codeShape.rateLimit` | F74 | 今の違反（`note-rate-limit.ts`・`note-delete-rate-limit.ts` の2件）を例外の一覧に登録する。消すのは、note の段階3 |
| `codeShape.env` | F71 | 例外なしで入る。今の違反は、F70 と F71 が消す |
| `cycles` | #785 の直後 | 今の循環を例外の一覧に登録する。消すのは #774 と #768 |

## 未決のこと（第6章に関わるもの）

記号は、ほかの章の作業表と重ならないよう、G から始める。

- **B-12**: （済み）DB を触る処理は `platform/database`、Redis だけを使う処理は `platform` の直下に置く（6.11）。今の分け方を決まりにした。この分け方のために動かすファイルは無い（名前と、ディレクトリの中の3ファイルは、6.20 の行）。#771 に書いた（2026-12-17）。
- **G-1**: （済み）ロールの材料もサーバーの設定も、DB から読むのは、トランザクションの中だけになった（3.23。2026-12-22 決定）。読み先は、そのトランザクションの接続。キャッシュが値を読む先は、プライマリ（6.17）。
- **G-2**: （済み）`platform` で、覚えずに待たずに起動している書き込み6か所は、待てるなら、その場で待つ。追跡には登録しない。集計のロックの解放だけは、今のまま待たない。作業は #776。6.12・6.13 と #776 に書いた（2026-12-17）。
- **G-3**: （済み）`platform/health.ts` の接続の確認（`SELECT 1`）は、`platform/database` の関数に分ける。`health.ts` は `ping()` の形で受け取る。例外にはしない。作業は #768。6.1 と #768 に書いた（2026-12-17）。
- **G-4**: （済み）`platform/queue-stats.ts` は、ファイルごと `platform/job-queue` へ移す。中身は変えない。例外にはしない。作業は #776。6.15 と #776 に書いた（2026-12-17）。
- **B-8・B-9**: （済み）ポートの実装を作る課題と、新旧の待ち合わせが並ぶ間の扱いは、第3章の作業表の「課題の順序」にある。
- **C-1**: （済み）第3章の作業表と同じ。#178 の「判定は、キャッシュ済みのロールを読まず、毎回 DB から読む」という決定は、3.23 で置き換わった。Role の詳細設計のうち、ロールの更新の認可を、トランザクションの中で DB から読む決まりは、そのまま残る。
- **C-6**: （済み）メモリと Redis の両方に値を持つキャッシュは、共通の部品1つで作る（6.11。2026-12-23）。本家の `RedisKVCache` は、そのままでは使わず、メソッドと引数の形を合わせる。作業は、上の 6.11 の行。
- **C-7**: （済み）絵文字の画像の URL は、作者の名前、ノートの本文、リアクションのどれも、12時間のキャッシュから読む（6.8。2026-12-22 決定）。
