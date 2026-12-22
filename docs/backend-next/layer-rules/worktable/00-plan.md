# 作業表（全体の進め方）

リファクタ（#766）の進め方、PR の分け方、終わりの条件を書く。章ごとの作業表（`03-composition.md` など）は、決まりの番号ごとに、今のコードとの違いと直す課題を書いている。この表は、課題と PR をまたぐことを書く。

リファクタの決定と作業は、規約と作業表が正しい。課題と申し送りの Issue（#767〜#779、#783、#785、#787〜#794、#796）は、決定と作業を規約と作業表へ写して、閉じた（2026-12-20）。Issue の本文は当時の経緯の記録で、後の決定で改めた記述を含む。食い違ったら、規約と作業表に従う。Issue の本文は、もう更新しない。

パスは、特に書かない限り `packages/backend-next/src/` からの相対。`test/` で始まるパスは `packages/backend-next/` から、`docs/`・`scripts/` で始まるパスはリポジトリのルートからの相対。

作業表のファイル:

| ファイル | 書いてあること |
| --- | --- |
| この表 | 進め方、PR の分け方、変えると決めた挙動、完了条件、PR の一覧 |
| [03-composition.md](03-composition.md)・[04-http.md](04-http.md)・[05-modules.md](05-modules.md)・[06-platform.md](06-platform.md)・[others.md](others.md) | 決まりの番号ごとの、今のコードとの違いと、直す課題。直すときに守ること。検査を入れる時期 |
| [checks.md](checks.md) | 課題が終わるときに、検査に足す決まりと、例外の一覧から消す行 |
| [deferred.md](deferred.md) | 後で判断すると決めた論点と、判断の材料 |
| [review-gate.md](review-gate.md) | PR を出す前に通す、規約のゲートの手順 |

## 課題の番号と名前

作業表は、課題を、閉じた Issue の番号で呼ぶ（「#771 が直す」など）。

| 番号 | 課題 |
| --- | --- |
| #768 | 資源の組み立てを `platform` から `composition` へ戻す |
| #769 | Inversify をやめ、文書を実態に合わせる |
| #770 | エンドポイント定義の置き場を1つにする |
| #771 | `composition` を配線だけにする |
| #772 | ロールのポリシー評価を業務コードへ戻す |
| #773 | 公開契約（`public.ts`）の基準を決めて揃える |
| #774 | モジュール間の循環を解く |
| #775 | 監査・認証結果・時刻・エラーの扱いを揃える |
| #776 | 定型コードの重複をまとめる |
| #777 | Entity の行を業務コードに通さない |
| #778 | 依存規則を機械的に検査する |
| #779 | テストと `src` の内部の結合を減らす |
| #785 | 互換性の証拠の読み先を、基準の commit に切り替える |
| #794 | 待たずに起動した処理の追跡の仕組みを `platform` に作る |

課題の間で決まっている順序は、[第3章の作業表](03-composition.md) の「課題の順序」にある。

このほかに、#789 は、サーバーの設定とロールの材料の読み方を、キャッシュへ切り替える作業を指す。機能の PR が行う（決まりは 3.23、6.4、6.6。作業は第6章の作業表）。#788（レート制限を共通の判定に入れるか）と #793（`RuntimeResources` を1つの型のまま残すか）は、決まった（2026-12-22。4.7・5.6・5.8 と 3.13）。#787・#790・#791・#796 は、[後で判断すること](deferred.md) の論点を指す。

## 進め方

- リファクタの間、新しい機能の実装は止める。リファクタを終え、規約を整えてから再開する（2026-12-15 決定）。新しい機能を足すための、途中の書き方は設けない。
- 方針を議論して決め、決定を規約と作業表に書いてから、着手する。決定を改めるときも同じ。Issue の本文には書かない。
- 課題や PR に着手する前に、[後で判断すること](deferred.md) を確かめる。自分の作業で解決できる項目は、作業に入れる。自分の作業の後に判断すると書いてある項目は、判断に要る材料（数え直した数、残った形）を、その項目に書き足す。
- 先送りしてよいのは、共通の契約（複数の機能が使う型、関数の形、置き場、挙動の決まり）を変えずに、後から判断できることに限る（2026-12-22 決定）。契約に関わる論点は、着手の前に決める。
- 議論の中で「今回は扱わない」と切り離した論点は、[後で判断すること](deferred.md) に、1論点を1項目として残す。論点の内容、切り離した理由、判断する時期（どの課題の後か）を書く。リファクタの中で扱わない論点は、そう書く。
- 判断した項目は、結論を規約か作業表に反映し、その PR で項目を消す。PR の説明に、どの項目を、どう判断したかを書く。扱わないと決めた場合も、理由を PR の説明に書いてから消す。
- 検査の追加と例外の削除は、[検査に足す決まりと、消す例外](checks.md) の、自分の課題の分を済みにする。
- リファクタの間に `packages/backend-next/` を変える PR と、下の「PR の一覧」にある PR は、出す前に、[規約のゲート](review-gate.md) に通す（2026-12-21 決定）。実装者とは別のエージェントが、差分を、基点の規約と作業表に照らし、「違反」「範囲外」「規約に無い判断」を返す。「規約に無い判断」が見つかったら、PR を出さずに止め、利用者が決めて、規約か作業表に書いてから進む。規約と作業表だけを変える PR は、利用者が直接確かめる。
- PR は #766 を参照する。

## PR の分け方

2026-12-20 に決めた。

- 実装の前に、どのファイルを、どの PR で、どう変えるかの計画を立てる。計画は、下の「PR の一覧」に置く。
- PR は、レビューの質を保てる大きさに分ける。分け方は、3つの部分で違う。

| 部分 | 分ける単位 | 中身 |
| --- | --- | --- |
| 土台 | 課題ごと | 仕組みを作る PR と、機械的な移動・import の付け替えだけの PR。#785、#778 の最初の検査、#779 のテストの移行、#794、各課題が最初に作る共通の部品、#768 のうち、接続と組み立ての分離と、共有の部品の供給 |
| 機能 | 機能ごと（`modules` のディレクトリ） | 今のコードを手本に、その機能のファイルを規約の最終形で書き直し、古いファイルと入れ替える。1つの機能につき1回 |
| 仕上げ | 課題ごと | #768 のうち、土台と機能の PR に入らなかった分（残った共有の土台をまとめる、migration の確認の後の初期化をまとめる）。最後に残る待ち合わせの撤去、最後の検査の追加、#769 |

- 機能の PR は、その機能に関わる残りの課題の分（定義を配列で返す、公開の入口の整理、入力の断片への置き換え、監査・エラー・基準時刻の扱いなど）を、まとめて済ませる。変わると決めてある挙動（下の一覧）も、同じ PR に入れる。PR の説明に、一覧のどれにあたるかを書く。
- 大きい5つの機能（ノート、連合、ロール、ドライブ、リバーシ）と、複数の機能が共有するファイル（`composition/http-app.ts`・`composition/create-runtime.ts`・`composition/note-routes.ts`・`platform/connect-resources.ts` など）は、1回では書き直さず、段階に分ける。段階に分ける機能では、段階ごとに、変えるファイルを分ける。2つの段階が変えるファイル（`composition/role-http.ts`・`composition/drive-files-http.ts` など）は、段階の表に書き、段階ごとに、変える範囲を限る。
- 機能の PR は、差分を1行ずつ読むのではなく、新しいファイルを規約と照らすことと、テストが通ることで確かめる。そのために、#779 のうち、今の `src` のままで進められるテストの書き換えと検査の追加を、機能の PR より先に済ませる。起動ヘルパへの切り替えは、#768 より先に済ませる。
- 今の `src` のままで進められるテストの書き換えは、「テストだけを変える PR」にして、「`src` の構造を変える PR」と分ける（#779）。構造を変える PR でテストが落ちたときに、原因を切り分けられる。公開名の追加やファイルの移動を待つテストと、組み立ての変更に伴って直すテストは、その変更と同じ PR で直す（8.2、10.5、10.6）。
- 土台と仕上げでは、機械的な変更と、判断の要る書き換えを、同じ PR に混ぜない。挙動が変わる変更は、別の PR にする。
- なぜ: `src` の7つの層の668ファイルのうち約500を触り、そのうち354は2つ以上の課題が触る（`composition` の `*-http.ts` は6〜8の課題）。変更の種類ごとに少しずつ変えると、同じファイルの途中の形が何度もできる。規約は最終形だけを書いているので、途中の形は規約と照らして確かめられない。
- 採らなかった案:
  - すべて課題ごとに分ける。機能の部分も、変更の種類ごとに少しずつ変える（下書きでは約200本。3回以上触るファイルが224、前後関係のいちばん長い列が48本になった）。
  - 土台も含めて、すべて機能ごとに分ける。
  - 今のコードを捨てて、本家から移植し直す（本家と同じ挙動になることの確認を、すべてやり直すことになる）。

PR の一覧を作るときに確かめたこと（2026-12-20）:

- #768 を、土台と仕上げにどう分けるか。機能の PR は、共有の部品（3.9）を資源から名前で受け取り、状態か解放を持つ機能の生成関数を `create-runtime.ts` から呼ばれる形で書くので、その供給が先に要る。確かめた結果、接続と組み立ての分離までを土台に置く（下の「#768 を土台に置く範囲」）。#768 は、#794 と、#779 の起動ヘルパの両方が済んでから進める（第3章の作業表の「課題の順序」）。
- 大きい機能と、共有するファイルの、段階の切り方。段階に分けるのは、ノート、連合、ロール、ドライブ、リバーシの5つ（下の「段階に分ける機能」）。共有するファイルは、機能の PR が、自分の行だけを変える。
- `develop` の `3aeba0cad0` での、件数の数え直し。分かった違いは、下の「調査の基準」に書いた。章の作業表の数は、まだ `428651dfa0` のもの。

## 範囲に含めないもの

- 本家相当の挙動（認可・エラー・保存結果・副作用の開始順）の変更。例外は、下の「挙動を変えると決めた箇所」だけ。
- `packages/backend-upstream` の複製と、適用済みの migration の書き換え。
- README・ROADMAP など、文書の肥大の整理（必要になった時点で、別に扱う）。
- 基本設計で不採用としたもの: 包括的なフレームワーク、AsyncLocalStorage、デコレーター、動的 Proxy、プラグイン探索。

## 挙動を変えると決めた箇所

「本家相当の挙動は変えない」の例外。ここに無い挙動の変更は、行わない。

| 課題 | 変わること |
| --- | --- |
| #768 | 組み立ての一部を、定期ジョブの登録の後へ動かす。内部イベントの購読か、ロールの材料の購読を開くところで起動に失敗したとき、定期ジョブの登録は済んでいる（今は登録されない）。購読用の Redis とジョブキューの Redis がどちらも使えないとき、先に報告されるのは、ジョブキューのエラーになる。終了のとき、登録の後へ動かした部品を、ジョブキューより先に閉じる |
| #770 | 共通ルータへ移す10パス（読み取りの `notes/show`・`notes`・charts の5本と、書き込みの `notes/create`・`notes/delete`・`notes/unrenote`）で、想定外の例外の扱いが共通ルータのものになる。認証より後の例外は、500 の本文が本家と同じ `info.e` 付きの形になり、ログのイベント名が `api.failed` になる。認証の途中の例外は、500 の本文は今と同じ（内部の情報なし）で、ログのイベント名が `api.authentication-failed` になる。正常時と 4xx の応答は変わらない |
| #771 | clip の末尾の送信タイマーを取り消す時点が、HTTP の停止の直後から、資源の解放のときへ遅れる。その間に発火した送信は、取り消されずに送られ、完了は待たれる |
| #772 | `notes/favorites/create` の判定の順が、本家と同じになる（移行済みと scope の不足が重なったとき、移行済みの拒否が先になる）。保存されたポリシーが壊れている場合（計算が例外になり、500 が返る。API からは作れない状態）に限り、ポリシーの値を使う前に結果が決まる経路で、500 が出なくなる。ポリシーを、値を使う時点で計算する形（5.9）に替えるため。認めるのは、変わった後の応答が本家と同じになる変化だけ（2026-12-20 に、凍結済みの呼び出し元に限らない範囲へ広げた）。例: `notes/favorites/delete` と `notes/thread-muting/delete` は、レート制限が無く、値を使わないので、ポリシーの計算による 500 を返さず、本家と同じ、通常の判定と削除へ進む（ほかに拒否の理由が無ければ、成功する。削除も行われる）。`chat/rooms/update` は、凍結・scope の不足・不正な入力の拒否が、500 より先に返る。本家は、ポリシーを、レート制限があるとき、`requireRolePolicy` があるとき、ハンドラの中で使うときにだけ計算する |
| #772（レート制限。2026-12-22 決定） | 資格の無い呼び出しの制限が、本家と同じ範囲に広がる。新しく消費するのは6つ: `notes/create`（1時間300回）、`notes/delete`・`notes/unrenote`（1時間300回・最短1秒）、`notes/favorites/create`（1時間20回）、`drive/folders/create`・`notes/thread-muting/create`（1時間10回）。どれも資格が要るので、資格の無い呼び出しは、今と同じく 401 になる。制限を超えたときだけ、401 が 429 に変わる。ほかの移植済みの操作は変わらない（16は今も消費している。`fetch-external-resources`・`i/webhooks/test`・`admin/system-webhook/test` は、内部のクライアントの要件で、消費の前に拒否される）。本番以外では、消費しないことは変わらないが、`notes/drafts/create`・`notes/drafts/update` でも、係数を求めるためにロールの材料を読む |
| #772（認可の窓口。2026-12-22 決定） | `limit` の無い操作では、凍結・移行済みの拒否が、ロールの材料の読み取りの失敗より先に返る（本家と同じ向き）。ユーザーの行と、ロールの材料を読む時点が、少し離れうる。ロールの要件や `limit` が無く、値も使わない操作は、ロールの材料を読まない。invite・emoji・avatar-decoration は、保存されたポリシーが壊れているとき、root でない管理者の呼び出しが 500 になる（本家と同じ。今は、管理者ならポリシーを計算せずに通す。5.7） |
| #776（note の段階3） | `notes/create` で、入力が不正なときの応答の JSON の項目の並びが、変わりうる。中身は変わらない（2026-12-22 決定） |
| #775 | 基準時刻を読む位置が、材料を読んだ後から、リクエストの冒頭へ移る箇所がある（Role の、トランザクションの外で判定する操作など: 公開のロールの読み取り、管理用の一覧、1件の表示。差は、今、最初に時刻を読むまでの処理にかかる時間。一覧は認可の材料を読んだ後、公開のロールの1件の表示は材料を読む前に、読んでいる）。トランザクションの中で、DB から読んだ材料で行うロールの判定は、移さない（5.12。2026-12-21 決定）。行のロックの後に判定する3つ（Page の削除、ピン留めの上限、ユーザー webhook の上限）と、ロックの前に判定する role の4操作（作成・削除・更新・割り当ての解除）が、これにあたる。このうち、role の4操作、ピン留めの上限、ユーザー webhook の上限の6か所は、時計を読む位置が、材料を読んだ後から、判定を呼ぶ直前（材料を読む前）へ移る（差は、材料の読み取りにかかる時間。トランザクションの中で読むことは変わらない。2026-12-21 決定）。監査ログの記録の時刻（ログの ID に入る）を、受け取った `now` で決めている操作（投稿の削除、キュー管理など）は、本家と同じ、書き込む時点の時計に変わる（5.14） |
| #776・#794 | 終了のとき、タイマーと購読（meta の定期の取得、チャンネルの関係のキャッシュの更新、アンテナのキャッシュの購読）が止まる時点が、各部品の解放の番から、追跡の完了を待つ前へ早まる。待たれる処理の範囲は変わらない |
| #776 | ユーザーが見つからないときの応答を、認証の失敗に揃える。今は 500 になる箇所がある（`platform/database` の13実装、`composition` の5ファイル・6か所、名前の違う同じ役割の実装が少なくとも2つ）。起きるのは、トークンの確認の直後に、ユーザーが削除された場合だけ |
| #776 | 待たずに起動していた書き込みを、待つ形に変える。変換した鍵の保存は、古い形式の鍵を読んだときに、その場で待つ（そのときだけ、保存を待つ分、読み取りが遅くなる）。Page の古い形式の内容の書き戻しも、表示のために読んだときに、その場で待つ（2026-12-22 決定。書き戻しが要ると判定した読み取りだけ、応答が遅くなる。ふつうは最初の1回。`inputType` が未知のブロックが残る Page と、書き戻しに失敗した Page は、今と同じく、読むたびに書き戻す。一覧に複数あれば、並べて書き、全部を待つ）。古い名前のロックの削除は、インスタンスのメタデータを取得するときに、その場で待つ。どちらも、応答の中身は変わらない。失敗しても、呼び出し元は失敗させない（今と同じログを書く）。`clean-remote-notes` のジョブは、ログと進捗の書き込みをアダプタが覚え、ジョブの終わりにまとめて待つ（今は、書き込みの完了を待たずにジョブが終わることがある）。本家は、どれも待たない |
| #771（user-mute、channel-mute） | 期限の切れたミュートを消すジョブは、消した後のキャッシュの更新を、ジョブの中で待ってから終わる（2026-12-20 に決めた。今は、更新を待たずにジョブが終わり、worker の停止と資源の解放が待つ）。変わるのは、ジョブが終わる時点だけ。そのために、ジョブの中の順は変えない。ユーザーの側を消して更新を始める、時刻を読み直す、チャンネルの側を消して更新を始める、の順のまま進め、始めた更新を、ジョブの終わりにまとめて待つ（ユーザーの側の更新を途中で待つと、2回目に読む時刻が遅れ、チャンネルの側で消える行が変わる）。途中で削除が失敗したときも、始めた更新は待つ。更新が失敗しても、ジョブは失敗させない（今と同じログを書く）。本家は、この更新を待たない |
| F60 | 古い種類のブロックを含む内容で Page を作成・更新したとき、最初の表示のときではなく、保存のときに、新しい形になる（2026-12-22 決定）。応答は変わらない。作成の後の書き戻しと、その失敗のログ（`page.content-write-failed`）は無くなる。作成で、参照ノートの件数の更新に失敗したときに残る Page も、新しい形になる。表示される前に管理者が削除したときの、監査ログの内容も、新しい形になる |
| user-detail | ユーザーの詳細表示の `movedTo` は、保存済みのユーザーだけから求める（2026-12-22 決定。`alsoKnownAs` と同じ扱い）。移行先が未登録のときは、`null` を返し、取得と登録を、後処理として待たずに始める。登録が済み、移行先の URI で保存済みのユーザーが見つかる表示から、ID が入る。今は（本家も）、表示の中で取得と登録を待ち、最初の表示から ID を返す。登録の失敗は、今は捨てているが、ログに書く。登録を始めるのは、表示の材料をすべて読めたときだけ（今は、ほかの材料と並べて始めているので、ほかの材料の読み取りに失敗しても、登録は進む） |
| federation の段階3・段階4 | 公開する Note と Activity、featured、Outbox は、材料を読み切ってから整形する（5.16。2026-12-22 決定）。整形に失敗する行があるときも、残りの材料を読む。読み取りと整形の両方が失敗するときは、読み取りの失敗が先になる。応答（500）とログ（種類と経路だけ）は変わらない |
| #776（role） | ロールの定義の変更と、割り当ての解除を知らせる処理の失敗を、ログに書く（6.12。今は、捨てている）。応答は変わらない |
| #776（note の段階3と段階4、abuse-reports） | 投稿の削除（Renote の解除を含む）、リモートの投票、通報の転送で、Activity を作る処理を、`modules/federation` の後処理の中へ移す（2026-12-22 決定）。Activity を作る処理（それに使う時計と乱数の読み取りを含む）が例外を投げた場合、応答のエラーや、後に続く処理（ノートの削除、投票の更新の配送、転送の監査ログ）の中止にはならず、配送の失敗としてログに書かれる。投票と通報の転送では、通常は起きない。投稿の削除では、公開範囲が「指定」の純粋なリノート（本文・CW・返信・投票・添付の無いもの）を消すときに、作者がローカルのユーザーで、連合に出す設定で、元の投稿が見つかると、必ず起きる。このとき、配送の失敗をログに書き、集計、検索の索引、ノートの削除へ進む（本家は、`deleted` を出した後に失敗し、ノートが消えない。2026-12-22 決定）。Renote の解除では、この失敗のログの `kind` が、`unrenote` から `delivery` に変わる。送る内容、始める順、宛先が読めないときの応答は、変わらない |
| #777 | リバーシの対局のキャッシュに、対局者の行を入れない。キャッシュから読んだときは、対局者を ID から DB で読み直す。本家は、キャッシュに対局者の行が無ければ ID から読み直すので、同じキャッシュを読める見込み（実装のときに確かめる） |
| #789（[後で判断すること](deferred.md) の C-1） | ロールの材料を、トランザクションの中を除いて、すべてキャッシュを通して読む形に揃える（3.23。2026-12-22 決定）。変更の通知が届かなかった場合、既定の設定では最大30秒（設定 `roleCache` で変えられる）、変更前のロールと割り当てで判定されうる。通知が届く場合も、変更を処理したプロセスの外では、届くまでのわずかな間、同じことが起きうる。ロールの管理の認可（管理用の一覧、1件の表示、基本ポリシーの更新）と、モデレーター・管理者の権限で他人のものを消す・止める操作も、同じ扱いになる（今は DB から読む）。ロールか割り当てを変えたプロセスでは、応答の前に捨てるので、次のリクエストから新しい値になる。`admin/show-user` が返す権限と、ロール・割り当ての一覧は、読む先が分かれるので、通知が届くまでの間、食い違いうる。レプリカを設定している場合、`admin/roles/list` の認可で読むユーザーの行は、読み先が、プライマリからレプリカに変わる（ほかの操作は、今もレプリカ）。アカウントの凍結と、割り当ての期限切れは、今と同じく、すぐ効く。Redis の購読が切れている間は、DB から読む（6.17） |
| #789（設定と、表示用のロール。2026-12-22 決定。3.23、6.4） | 今、毎回 DB から読んでいる、サーバーの設定、基本ポリシー、root のユーザーと、表示のためにまとめて読むロールを、キャッシュから読む。設定、基本ポリシー、root の変更は、処理したプロセスでは応答の前に効き、ほかのプロセスでは、通知が届いてから効く。通知が届かなければ、次の5分ごとの取り直しまで、変更前の値のまま（取り直しが失敗したら、その次まで）。上限の値、機能の可否、未ログインの人に見せる範囲、root の判定に及ぶ。本家は、通知が届かなければ、次の設定の変更か再起動まで、古いまま。表示用のロールは、通知が届かなければ、既定の設定で最大30秒、変更前のまま。バッジのほか、見ている人がモデレーターかの判定にも使う。DB を直接書き換えた設定は、すぐには効かず、最大5分かかる。1つの応答の中で、設定の新旧が混ざるのは、読み取りの間に、通知か取り直しで値が替わった場合だけになる。設定かロールを DB から読めないときも、キャッシュに値があれば、操作は失敗しない（今は、500 か、後の処理の失敗のログになる） |
| 絵文字の画像の URL（F62 と、表示を持つ機能。2026-12-22 決定。6.8） | ほかのサーバーのカスタム絵文字の画像の URL を、ユーザーの名前、ノートの本文、リアクションのどれも、12時間のキャッシュから読む。相手のサーバーが画像を差し替えると、本文とリアクションでも、プロセスごとに最大12時間、前の URL を返す（今は、取り込んだ直後から新しい URL）。作者の名前で変わるのは、ほかのサーバーのユーザーを表示しうる、ドライブの表示だけの見込み（管理用の一覧と、モデレーターが他人のファイルを見る1件の表示）。URL が空の絵文字を、本文、リアクション、Page、ドライブでも、空の文字列で返す（今は除いている）。Page とドライブで、`名前@ホスト` の形の絵文字も解決する。見つからなかった絵文字を覚えないので、今もキャッシュを使っている表示では、後から取り込んだ絵文字が、すぐに出る（今は最大12時間出ない）。無い絵文字を含む表示では、毎回1回クエリが出る。絵文字を DB から読めないときも、キャッシュにそろっていれば、表示は失敗しない。キャッシュに無い分を読む先は、レプリカからプライマリに変わる（レプリカを設定している場合だけ）。見つからなかった絵文字を覚えないことと、プライマリから読むことのほかは、本家と同じ |
| F61（2026-12-22 決定。6.17） | Redis の購読が切れている間、変更の通知で更新するメモリのキャッシュを、すべて「値を捨てて、DB のプライマリから読む」に揃える。ロールの材料は、今は読み取りが失敗し、500 になる。切り替えの後は、DB の値で判定した結果を返す。発行用の接続が切れたときも、子プロセスが終わるまでの間、読み取りは失敗しなくなる（発行が失敗することと、子プロセスが終わることは変わらない）（#119 で決めた「DB へ切り替えない」を置き換える）。サーバーの設定、アバターの飾り、チャンネルの関係、アンテナは、今は古い値を使い続ける（本家と同じ）。切り替えの後は、切れている間も、つながり直した後も、DB の値になる。チャンネルの関係と、アンテナが使うフォローの一覧は、Redis にも値があるので、つながり直した後、最大で約31分（Redis の30分と、メモリの60秒）、古い値が残りうる。切れている間の、チャンネルのミュートが登録済みかの判定は、DB の値で行う。切れている間に止めたアンテナは、一覧から消える。アンテナのキャッシュは、閉じた後の呼び出しを拒否する。切れている間は、DB の読み取りが増える。平常時も、この4つとロールの材料のキャッシュは、メモリに入れる値を読む先が、レプリカからプライマリに変わる（レプリカを設定している場合だけ）。購読が切れていないときも、サーバーの設定は、読み取りの途中で変更の通知を受けたら、読んだ値をメモリに入れない。今は、通知の新しい値を、先に始めた読み取りの古い値で上書きすることがある（本家の `MetaService` と同じ） |

## どの課題にも共通の完了条件

- 上の一覧を除いて、認可・エラー・保存結果・副作用の開始順が変わっていない。既存のテストが通ることで確かめる。
- 章の作業表の、自分の行を消している。ほかの課題に作業が残る行は、その作業と課題を残す。
- [検査に足す決まりと、消す例外](checks.md) の、自分の分が済みになっている。複数の課題が受け持つ行は、自分の分を済ませ、残る作業と課題をその行に書けば、満たしたことにする。

## 課題ごとの完了条件

章の作業表の行からは読み取りにくい条件を、課題ごとに書く。ここに無い課題は、章の作業表の自分の行がすべて消えたときに終わる。

**#785**

1. 何も変えていない `develop` で、契約テストがすべて通る。
2. 読み先の切り替えを入れた状態で、すべて通る。
3. 次の変更を重ねた状態でも、すべて通る: `src` のファイルの移動、`test` への追記、`package.json` の変更、lock の変更（依存を1つ消す）、`docs/backend-next` のパスの修正、`docs/backend-next/GOALS.md` と基本設計への追記。落ちるものがあれば、固定の範囲を広げるか、その文書を変えないかを、その時点で決める。

**#794**

- 6.12〜6.14 の要件をすべて満たす仕組みが `platform` にあり、unit テストがある。
- `platform` の1〜2ファイルが、この仕組みを使う形に移っている。
- 失敗のログのイベント名、処理を始める時点、終了のときの待ちの順が変わっていない（既存のテストが通る）。
- unit テストが、次の2つを確かめている: 起動元を止めた後に、新しい処理が始まらない。待っている間に登録された処理も待たれる（親を待ち始めた後に、子が登録される場合）。

**#771**

`composition` の全体に関わる条件。ほかの課題が受け持つ作業を含むので、#771 が終わるときに、満たされていることを確かめる。

- `composition` に、エンドポイントの名前・権限・エラーの ID の直書きが無い。レート制限のエラーの ID（`composition` に14か所: `*-http.ts` の12ファイルと、`user-mute.ts` の2か所。ほかに `http` の4ファイル）は、#775 が共通のエラーを作ったときに消える。
- `composition` が、Entity と `typeorm` を import していない。`dataSource`・`manager` は渡すだけで、メソッドを呼んでいない。#768 と #772 が受け持つファイルの分は、その課題が終わるのを待つ。
- `composition` が、`ioredis` を import せず、Redis のコマンドを呼んでいない。#768 が受け持つファイル（`posting-notifications.ts`・`user-mute.ts`）の分は、#768 が終わるのを待つ。
- 行き先を名指しされていない `composition` のファイルに、読んで整形を呼ぶ口と、ポートを決まった順で呼ぶ手順が残っていない。
- 認可の材料の組み立てが、共通の関数を使い、ファイルごとの手書きが無い。この作業は #772 が行う。#771 は作業せず、満たされていることだけを確かめる。
- Role の2か所（`composition/default-role-policies.ts` と、`composition/role-http.ts` に直書きした `admin/roles/update-default-policies` の定義）が、決まりに合っている。
- `composition/*-http.ts` と `default-role-policies.ts` に、実行中の処理を覚える `Set` と `idle` の実装が無い。`http-app.ts` に、機能ごとの `idle` の登録が無い。消す課題の内訳は、第3章の作業表の「待ち合わせを消す順」。
- 待たずに起動した処理の、失敗のログのイベント名が変わっていない（#770 が共通ルータへ移す10パスの `api.failed` は別）。

## 終わりの条件

- 14の課題が、共通の完了条件と、課題ごとの完了条件を満たしている。見送る課題は、理由を残している。
- 章の作業表の行が、すべて消えている。[検査に足す決まりと、消す例外](checks.md) のすべての行に、済みの印が付いている。見送る作業は、理由を書く。
- [後で判断すること](deferred.md) の項目が、すべて消えている。リファクタの後へ持ち越す項目は、引き継ぐ先を決めてから消す。
- 章に出てくる仕組みの実名（未決の E-3・F-2・H-2）が、章に書き足されている。
- ここまで済んだら、規約の README の冒頭の注と、`worktable/` を消し、新しい機能の実装を再開する。親の Issue（#766）は、頼まれたときに閉じる。

## 調査の基準

- 章の作業表の行番号と数は、`develop` の `428651dfa0`（2026-12-13）のもの。
- 2026-12-20 の `develop` は `3aeba0cad0` で、18コミット先にある（#763〜#765。タイムラインと検索の機能が増えた）。この時点の `src` は671ファイル。`index.ts` と型の宣言の2ファイルを除いた、7つの層の668ファイルを調べた。
- 章の作業表の数は、PR の一覧を作るときと、実装のときに、数え直す。数え直しで分かっている違い:
  - `isModerator: false` の固定（5.10）は、27か所から28か所に増えた（`isModerator: false` という文字列は、`428651dfa0` で28か所、`3aeba0cad0` で29か所。どちらも、ユーザーがいない場合の評価結果を返す `modules/role/privileges.ts` の1か所を含み、これは固定に数えない）。増えた1か所は `modules/note/list-role-timelines.ts`。UseCase が認可へ渡す直前に `false` を書くファイルは、4から5になった（対応する `readActor` は `platform/database/list-role-timeline-store.ts`）。
  - 日付から ID への変換の手書き（5.17）は、作業表の3か所のほかに、似た形が少なくとも4か所ある（`modules/note/channel-timeline.ts`・`modules/note/list-role-timelines.ts`・`modules/search/notes.ts`・`modules/emoji/admin.ts`）。本家との対応は確かめていない。共通の関数に置き換えるかは、#776 の実装のときに、1か所ずつ確かめる。
  - 本文のない Renote の判定の手書き（5.23）のうち、作業表が `note/public-timelines.ts` と書いている1か所は、`3aeba0cad0` では `modules/note/fanout-timeline.ts` にある。
  - Redis のコマンドを直接呼ぶ `composition` のファイル（3.21）: 作業表は6。`3aeba0cad0` では、`list-role-timelines-http.ts` を加えて7。
  - コンストラクタの引数に `code` を持つ、`modules` のエラーのクラス（5.13）: `3aeba0cad0` で29個（ログ用のものを含む）。`extends Error` のクラスは70個（作業表は68）。
  - 共有の部品の生成（3.9）: `composition` で `createIdCodec` を呼ぶのは71ファイル（作業表は68）。`platform/connect-resources.ts` の中でも11か所で呼ぶ。
  - ロールの材料を DB から読む経路（3.23）: `composition` が28ファイル、`platform/database` が17ファイル（作業表は27と17）。
  - `test/integration` で `connectResources` を直接呼ぶのは160ファイル（作業表は157）。起動ヘルパへ移すのは、接続そのものを確かめる7本を除いた153本。integration のほかに、直接呼ぶテストが5ファイルある（unit が1、replication が2、acceptance が1、fixtures が1）。
  - `vi.spyOn(resources.<部品>, …)` の形は55ファイル・106か所（作業表は109か所）。ほかに、資源そのものを対象にする `vi.spyOn(resources, '<名前>')` の形が4か所ある。差し替えの影響を確かめるときは、両方を見る。

## PR の一覧

2026-12-20 に作った。数とファイルは、`develop` の `3aeba0cad0` のもの。

- 土台は、順と、触るファイルまで書く。順を間違えると、後ろの PR が止まるため。
- 機能は、1つの機能を1行で書く。触るファイルの細かい一覧は、土台の PR がファイルを動かすたびに古くなるので、着手するときに、その機能の分だけを書く（書くことは、下の「機能の PR に着手するときに書くこと」）。
- 仕上げは、することを1行ずつ書く。中身は、土台と機能が済んだ後の形で決まる。
- PR の番号（`F01` など）は、この表の中だけの呼び名。GitHub の番号ではない。済んだ PR は、行を消さずに、番号の後ろに GitHub の PR の番号を書く。
- 本数は、土台が62本（「分けてよい」と書いた PR を分けると、約70本）、機能が約70本（60の機能。大きい5つを段階に分ける）、仕上げが9本。合わせて約140本。

### 土台

機能の PR は、土台がすべて済んでから始める。土台の中の順は、「先に要る PR」のとおり。「先に要る PR」が済んでいれば、並べて進めてよい。#768 の PR（F49〜F56）と、F59・F61 は、起動ヘルパへの移行（F11〜F22）と、追跡（F29）がすべて済んでから始める。

触るファイルの「ほか n」は、import の付け替えだけのファイルの数。新しく作るファイルは、名前が決まっていないものがあるので、置き場だけを書く。

**互換性の証拠（#785）と、最初の検査（#778）**

| PR | すること | 触るファイル | 先に要る PR | 挙動の変更 |
| --- | --- | --- | --- | --- |
| F01 | 契約テストが読む証拠を、基準の commit の内容に切り替える（#785） | `scripts` に、基準の commit から読む関数と、基準の commit を書いたファイルを足す。`scripts/parallel-inputs.mjs` と、証拠を直接読む契約テスト2本の読み取りを替える。契約テストを1本足す。運用の文書3つを直す | — | なし |
| F02 | `Logger` と `AccessLogMetadata` の型を `application` へ移す | `platform/logger.ts`、`platform/log-format.ts`、ほか56 | F01 | なし |
| F03 | `DiagnosticError` を `application` へ移す | `platform/diagnostic-error.ts`、ほか31 | F02 | なし |
| F04 | 静的な資産と絵文字の画像を読む契約を `application` に置く（`http` と `platform` の間の import を消す） | `http/emoji-images-api.ts`、`http/static-assets-api.ts`、`platform/images/emoji-image-assets.ts`、`platform/static-assets.ts` | F01 | なし |
| F05 | ID の方式と、CIDR の解析と、検索の範囲の型（`SearchScope`）を `application` へ移す（`config` から上の層への import を消す。7.2） | `config/load-config.ts`、`config/types.ts`、`platform/id-codec.ts`、`platform/outbound-http/private-address.ts`、`modules/search/public.ts`（`SearchScope`。使うのは、これと `config` の2ファイルだけ）、これらを直接 import するテスト | F03 | なし |
| F06 | `modules/user-list/public.ts` の `Date.now()` を引数に替える。接続の型の別名を `platform` に置く（3.20、3.21） | `modules/user-list/public.ts`、`composition/user-lists-http.ts`、`test/unit/user-lists.test.ts`、型の別名を公開する `platform/database` と `platform` のファイル | F05 | なし |
| F07 | 層の向き、公開の入口、Entity の import、禁止するパッケージ、接続のメソッドの呼び出し、`modules` の時刻と乱数の直接の使用の検査を入れる。今の違反を、例外の一覧に登録する。違反が無くなった例外の行を知らせるテストと、設定ファイルに書いた決まりの番号が実在することのテストを入れる | 検査の設定ファイル、例外の一覧、`packages/backend-next/eslint.config.js`、unit テスト | F02〜F06 | なし |
| F08 | import の循環と、モジュールの間の、名指しで決めた向き（5.22）の検査を入れる（型だけの import も数える） | 検査の設定ファイル、例外の一覧、unit テスト | F07 | なし |
| F09 | Entity の値が `modules` へ渡る箇所と、`RETURNING *` の結果をキャストや展開で返す書き方の検査を入れる。検査の実名を規約に書き足す | 検査の設定ファイル、例外の一覧、unit テスト、規約の第9章 | F07 | なし |

- F04〜F06 は、最初の検査で例外に載せないと決めた違反（[検査に足す決まりと、消す例外](checks.md)）を、検査の前に消す。
- 検査の設定ファイルと例外の一覧の名前は、F07 が決める（未決の H-2）。
- F07〜F09 で、章の作業表の「検査の時期」に「#785 の直後」と書いた検査が、すべて入る。F10 より後の PR は、F07〜F09 がすべて済んでから始める（表の「先に要る PR」に F09 と書いた行は、F07〜F09 のすべてを指す）。

**テスト（#779 の先行分）**

| PR | すること | 触るファイル | 先に要る PR | 挙動の変更 |
| --- | --- | --- | --- | --- |
| F10 | integration 用の起動ヘルパを `test/helpers` に足す。中では、今の `connectResources` を呼ぶ（`createRuntime` を呼ぶ形に替えるのは F55） | 新しいヘルパ1つと、その unit テスト | F09 | なし |
| F11〜F22 | integration の153本を、起動ヘルパを使う形に替える。12本の PR に分ける（下の表） | `test/integration` の153本 | F10 | なし |
| F23 | `test/unit` の直下にあって、モジュールの内部を import するテスト10本を、モジュールごとのディレクトリへ移す。すでに公開の入口にある名前を、入口から import する形に替える（4本） | 移す10本と、import を替える4本（`test/unit/federation/remote-user.test.ts`・`test/unit/note/notification-policy.test.ts`・`test/integration/role-update.test.ts`・`test/helpers/local-follow-collections.ts`） | F09 | なし |
| F24 | テストから `src` の内部への import の検査を入れる。残る違反（6件。第8章の作業表の 8.2）を、例外の一覧に登録する | 検査の設定ファイル、例外の一覧、unit テスト | F23 | なし |
| F25 | 文字列で `src` のファイルを指す `vi.mock`（20か所）を、`vi.mock(import('…'), …)` の形に替える | `test/unit` と `test/integration` の8本 | F09 | なし |
| F26 | 文字列で `src` のファイルを指す `vi.mock` を、検査で禁じる | 検査の設定ファイル | F25 | なし |
| F27 | ビルドの前に `built` を消す処理、ビルドした成果物（`backend-next` と `backend-upstream` の `built`）の鮮度の検査、動かさないと決めた9ファイルが今のパスにあることの検査、現行の説明に書いた `src`・`test` のパスが実在することの検査（過去の記録にあたる文書を分けて、名前を挙げて外す。10.3）、`test` の `.ts` と `.mjs` に書かれた、backend-next の `built/….js` に対応する `src/….ts` が実在することの検査（変数を含むパスは、ディレクトリの実在だけ。本家の写しの `.txt` は対象外。10.5）を入れる | `packages/backend-next/package.json`、`packages/backend-next/AGENTS.md`、検査のスクリプト、unit テスト | F09 | なし |

F11〜F22 の分け方。`test/integration` のファイルを、起動の形ごとに分ける。複数の形にあてはまるテストは、表の下の行に入れる。

| PR | 対象 | 本数 |
| --- | --- | --- |
| F11〜F16 | 資源を1組だけ作り、HTTP のアプリを1つ作るテスト。ファイル名の順に6つに分ける | 19、19、16、15、20、13 |
| F17・F18 | HTTP のアプリを複数作るテスト | 11、12 |
| F19 | HTTP のアプリを作らないテスト | 8 |
| F20・F21 | 資源を複数組作るテスト | 8、7 |
| F22 | 自分で準備を持つテスト | 5 |

- 接続そのものを確かめる7本（`test/integration/resources.test.ts`・`test/integration/health.test.ts`・`test/integration/role-publish-timeout.test.ts`・`test/integration/meta-initialization.test.ts`・`test/integration/database-diagnostics.test.ts`・`test/integration/system-schedulers.test.ts`・`test/integration/database-options.test.ts`）は、替えない。#768 の PR が、接続だけの確認と、組み立ての確認に分ける。
- F27 が `package.json` を変えるときは、#785 の固定の範囲との関係を、先に確かめる。

**追跡（#794）**

| PR | すること | 触るファイル | 先に要る PR | 挙動の変更 |
| --- | --- | --- | --- | --- |
| F28 | 追跡の仕組みを `platform` に作る（6.12〜6.14）。「遅らせて起動する」と、「待つ前に呼ぶ、起動元を止める処理」の登録を含む | `platform` に新しいファイル1つと、その unit テスト | F09 | なし |
| F29 | 資源の組に追跡を1つ持たせ、資源の解放の中で待つ。HTTP の停止にも、「追跡を待つ」を足す（受付を止めた後、キュー管理用の接続を閉じる前。6.14）。お知らせの既読の発行を、追跡を使う形に移す。発行を待っているテストの待ち方を、追跡を待つ形に替える | `platform/connect-resources.ts`、`processes/http.ts`、`platform/announcement-publisher.ts`、`composition/announcements-http.ts`、`test/integration/announcements.test.ts` と、発行の unit テスト | F28、F17 | なし |

- F29 が移す部品は、連鎖が無いもの。お知らせの既読の発行（`platform/announcement-publisher.ts`）は、発行の Promise をそのまま待つ形で、中から別の処理を起動しない。投票の後の処理（`platform/poll-vote-effects.ts`）は選ばない。配送の中から、変換した鍵の保存（`platform/user-keypair.ts`）を待たずに起動するので、連鎖がある。
- F29 が F17 を待つのは、お知らせのテスト（`test/integration/announcements.test.ts`。HTTP のアプリを2つ作る）が起動ヘルパを使う形になってから、待ち方を替えるため。
- HTTP の停止に「追跡を待つ」を足すのは、F29。今は、HTTP の停止が、お知らせの既読の発行の完了を待っている（`test/integration/announcements.test.ts` が確かめている）。資源の解放のときにだけ待つ形にすると、この保証が変わる。後の PR（F48、queue など）は、F29 が足した待ちに頼る。

**全機能にまたがる移動**

機能の PR が1回で済むように、多くの機能が import する型と関数の置き場を、先に動かす。中身は変えない。葉のモジュールの検査（[検査に足す決まりと、消す例外](checks.md)）は、モジュールを作った PR が足す: `pagination` は F30、ノートの言葉のモジュールは F32、`audit` は F33、`hashtag` は、機能の hashtag の PR。

| PR | すること | 触るファイル | 先に要る PR | 挙動の変更 |
| --- | --- | --- | --- | --- |
| F30 | ページングを、`modules/shared` から独立したモジュールへ移す（5.17） | `modules/shared/pagination.ts`、ほか38 | F24 | なし |
| F31 | Actor・投稿・ジョブの名前の、共有する型を分ける（循環を解く。#774） | `modules/federation/public.ts`、`modules/federation/remote-actor.ts`、`modules/federation/remote-user.ts`、`modules/note/antenna-plan.ts`、`modules/note/create-contract.ts`、`modules/note/public.ts`、`platform/job-queue/business-jobs.ts`、`platform/job-queue/runtime.ts`、`composition/queue-workers.ts` | F09 | なし |
| F32 | 純粋な Renote の判定を、独立したモジュールへ移す（5.23） | `modules/federation/note-activity.ts`、`modules/federation/note-deletion.ts`、`modules/federation/public.ts`、`modules/note-draft/validate.ts`、`modules/note/delete-note.ts`、`composition/published-activity.ts`、`modules/stream` の6ファイル。同じ判定を手で書いている `modules/note/create-note.ts`・`modules/note/fanout-timeline.ts`・`platform/database/note-notifications.ts` も、同じ関数に替える。`isPureRenote` を公開の入口から読むテストの import も替える | F31 | なし |
| F33 | 監査の一覧を、`modules/audit` から独立したモジュールへ移す（`modules/audit` を、ほかのモジュールを import しない形にする。#774） | `modules/audit/read.ts`、`composition/moderation-logs-http.ts`、`platform/database/moderation-log.ts`、`test/integration/moderation-logs-read.test.ts`、例外の一覧 | F30 | なし |
| F34 | `ipRateActor` を `platform` へ移す（`user-mute.ts` の循環を解く前提） | `composition/flash-http.ts`、`platform/api-rate-limit.ts`、ほか約10 | F09 | なし |
| F58 | タイムラインの名前の型を、ノートの言葉の葉のモジュールに宣言する（6.11。本家の `FanoutTimelineName` と同じ15種）。名前を受け取るポートと、`platform` の関数の引数を、`string` から、その型に替える。名前の文字列は変えない | `modules/note/timeline-plan.ts`、`modules/note/fanout-timeline.ts`、`modules/note/public-timelines.ts`、`modules/note/channel-timeline.ts`、`modules/note/list-role-timelines.ts`、`platform/timeline-list-reader.ts`。F32 が作る葉のモジュールの、型のファイルと `public.ts`。`platform/timeline-cache.ts` は、`modules/note/timeline-plan.ts` の型を受け取っているので、型が替わったことを確かめるだけ。名前を受け取らず、ID から名前を作っている3つの経路（アンテナの `readList`・`removeCandidate`、ロールのタイムラインの `readRoleIds`、Outbox の `readTimelineIds`）は、ポートの変更が要るので、それぞれの機能の PR（antenna、note の段階6、federation の段階4）が直す | F32 | なし |

**共通の部品**

機能の PR が使う、共通の関数と仕組みを作る。使う側の置き換えは、機能の PR が行う。

| PR | すること | 触るファイル | 先に要る PR | 挙動の変更 |
| --- | --- | --- | --- | --- |
| F35 | 入力の、共通の断片（ID、空の入力、ページングの4項目、件数）を `modules/access` に置く（5.11）。日付と ID を片側ずつ変換する、2つ目の範囲の関数を `modules/pagination` に置く（5.17） | `modules/access/input.ts`、`modules/access/public.ts`、F30 が作ったモジュール | F30 | なし |
| F36 | DB の側の、ページングの境目、ノートの JOIN、作者の読み取りの共通の関数を置く（6.8）。作者の読み取りの関数と、ノートの材料を読む関数（`createNoteReader`）は、サーバーの設定、ロールの材料、絵文字のキャッシュの読み方を、省略できない引数で受け取る新しい関数を作る。ノートの材料を読む新しい関数は、作者、本文、リアクションの絵文字を、まとめて1回、キャッシュに問い合わせる。各機能の PR は、自分の呼び出しを、新しい関数へ替える。今の `readNoteAuthors`・`readUserRoleMaterials`・`createNoteReader` は、使う機能がすべて切り替わるまで残し、note の段階6が消す | `platform/database/joined-note-page.ts`、`platform/database/note-authors.ts`、`platform/database/note-reader.ts`、`platform/database/note-query-filters.ts`。作者とノートの読み取りの分は、別の PR にする（F43・F46・F62 を待つ）。ページングと JOIN は、F30 の後に始めてよい | F30。作者とノートの読み取りの分は、F43・F46・F62 も | なし |
| F62 | 絵文字のキャッシュ（`remote`）の読み方を、6.8 の形にする。挙動の変更だけの PR にする。見つからなかった絵文字を覚えない。キャッシュに無い分は、ホストと名前を配列で渡す1回のクエリで、プライマリから読み、要求した組だけを拾う（今は、ホストごとの条件を並べているので、件数が多いと、クエリの引数の上限を超える）。期待値を変えるテストは、`test/unit/actor-emoji-cache.test.ts` の3本（無いことを12時間覚える確認、読み取りに失敗した後に、無い絵文字が空で返る確認、クエリの条件の形を比べる確認）、`test/integration/actor-emoji-cache.test.ts` の同じ確認、`test/integration/public-emojis.test.ts` の、本家の先読みと違うことの確認。絵文字の表を使えなくして、キャッシュだけで返ることを確かめているテスト（上の integration の2本）は、見つからない絵文字を要求から外す（覚えないので、DB を読みに行って失敗する）。件数の多い組を1回で読めることを確かめるテストを足す。直す文書は、設計書 `docs/superpowers/specs/2026-11-16-actor-emoji-cache-design.md` の3か所（無いことも12時間覚える、ノートの本文とドライブは対象にしない、本家の先読みの読み直しを写さない） | `platform/actor-emoji-cache.ts`、上のテストと文書 | F11〜F22 | 「挙動を変えると決めた箇所」の絵文字の行 |
| F37 | 生のクエリ文字列を読む、共通の関数を `http` に置く | `http/api-request.ts`、`http/activitypub-follow-collections-api.ts`、`http/activitypub-outbox-api.ts`、`http/url-preview-api.ts` | F09 | なし |
| F38 | 必須の Redis の接続を作る、共通の関数を `platform` に置く | `platform/connect-resources.ts` | F29 | なし |
| F39 | 定期ジョブの処理器の枠と、失敗のログを共通にする（6.15） | `platform/job-queue` の7ファイル（`clean-charts.ts`・`clean-remote-notes.ts`・`daily-cleanup.ts`・`expired-mutings.ts`・`resync-charts.ts`・`retention.ts`・`worker-logging.ts`） | F31 | なし |
| F40 | 共通の 429 のエラー、エンドポイントのエラーの表と、表を引く共通の関数を作る。監査を待たずに書く共通のポートを作り、追跡につなぐ。`modules/audit/public.ts` を、公開する名前だけにする（4.5、4.6、5.13、5.14、5.19）。エラーと監査で、2本に分けてよい | `http/api-error.ts`、`modules/access/errors.ts`、`modules/access/public.ts`、`modules/audit/public.ts`、`platform/database/moderation-log.ts` | F29、F33 | なし |
| F41 | 共通ルータが、リクエストの冒頭で読んだ基準時刻を、定義へ渡す | `http/api-endpoint.ts` | F40 | なし（使う側を替えたときに変わる） |
| F42 | 認可の要件に、ロールポリシーと移行済みと、共通の拒否の理由を足す。`limit` の型と、制限を消費する部品の型を宣言する。呼び出し元の値（`actor`・`role()`）の、窓口が使う最小の型と、要件に書けるポリシーの名前を宣言し、`modules/role` の項目名との一致を型で確かめる（5.9）。窓口は `authorize<A extends Caller>(read: (id: string) => Promise<A>): Promise<A>` の形で、渡された関数の戻り値の型を返す。呼び出し元を読む・制限を消費する・判定するを1回で行う、非同期の `access.authorize(読み取りの関数)` を作る（5.6〜5.9）。判定は「凍結と移行済み」「ロールとポリシー」「scope」の純粋な関数に分け、条件は `needsCaller` と `checksAccount` に分ける。待ち忘れの検査を足す。unit テストで、判定と消費の順、係数が0以下のとき、資格が任意で `limit` があるときの scope の順、呼び出し元が要らず `limit` も無い定義の scope（例: `clips/notes`）、root・ポリシー・管理者を見る順、`role()` を呼ばない場合を確かめる | `http/api-error.ts`、`modules/access/authorize.ts`、`modules/access/errors.ts`、`modules/access/public.ts`、`modules/role/model.ts`、`modules/role/update-contract.ts`、検査のテスト | F40、F44 | なし（使う側を替えたときに変わる） |
| F43 | 材料と基準時刻から、事実とポリシー値をまとめて返す `modules/role` の関数と、呼び出し元の行を読んで `role()` を返す `platform/database` の関数1つを作る（3.22、6.6）。`role()` は、最初に呼ばれたときに残りの材料を読み、結果を使い回す。root かどうかは、ロールの選択もポリシーの計算もせずに返す（5.9）。DB から読む経路と、キャッシュを通す経路を、同じ型で渡せるようにする（3.23）。トランザクションの接続で、同じ関数を作れるようにする（6.7）。キャッシュを通す経路は、基本ポリシーと root のユーザーを、設定のキャッシュから読む（3.23）。両方の経路に、複数のユーザーの割り当てをまとめて読む口を足す（6.6）。並行した要求で同じユーザーの分を重ねて読まないこと、読み取りの途中で通知を受けたユーザーの分をキャッシュに残さないこと、件数の上限で追い出されても結果が欠けないことを、unit テストで確かめる | `modules/role/access.ts`、`modules/role/public.ts`、`platform/database/role-authorization-facts.ts`、`platform/database/user-role-facts.ts`、`platform/database/role-materials.ts`、`platform/role-materials.ts`、`platform/role-material-cache.ts` | F42、F46 | なし（使う側を替えたときに変わる） |
| F44 | 今の、渡された事実で判定する `access.authorize(事実)` を、`authorizeFacts` という名前に替える。中身は変えない、機械的な PR。`modules/access` の、テストだけが使う公開の名前を外す | `modules/access/authorize.ts`、`modules/access/public.ts`、呼び出している `modules` の71ファイル、`test/unit/access/authorize.test.ts` と、`authorize` を直接呼ぶテスト | F09 | なし |
| F45 | 共通ルータに、定義の名前の重複の検出（4.10）、`charset`（4.3）、定義の `limit`（4.7）を足す。資格の無い呼び出しの制限の消費と、認証結果へ消費の部品を結び付ける処理、呼び出し元が要る条件（ロールポリシーを含む）、認可が終わっているかの条件（4.9）を入れる。`http-app.ts` に、全機能の一覧と、共通ルータの1回の呼び出しを置く（一覧は空から始める）。消費の部品は、F56 が供給するまで、任意の引数にする。`limit` を持つ定義があるのに部品が渡されていなければ、組み立ての時点でエラーにする。unit テストで、このエラーと、資格の無い呼び出しの消費の位置、呼び出し元が要らず `limit` も無い定義の scope を確かめる。制限と認可の条件で、2本に分けてよい | `http/api-endpoint.ts`、`composition/http-app.ts`、`platform/api-rate-limit.ts` | F34、F41、F42 | なし（`limit` を書いた定義が入ったときに変わる） |
| F46 | meta の内部の型と、用途ごとの変換を置く（Entity の行を、キャッシュから外へ出さない）。内部の型は、`rootUser` を除く全列を持つ、読み取り専用の型にし、6.3 の型検査を付ける。取り直しも、この型で返す。項目の名前は変えないので、まだ切り替わっていない機能は、そのまま受け取れる。機能ごとの型へ変換して受け取る形に替えるのは、機能の PR。`metaUpdated` の本体は、全列のまま出す（`reset-db` は、取り直した値を、そのまま本体にしている）。`readNoteAuthors` が受け取る設定の型は、使う3項目（`iconUrl`・`rootUserId`・`showRoleBadgesOfRemoteUsers`）に狭める。結合テストの共通のヘルパに、設定の行を書いた後、キャッシュを取り直すものを足す | `platform/database/meta.ts`、`platform/meta-cache.ts`、`platform/connect-resources.ts`、`platform/database/note-authors.ts`、`test/helpers`、`test/integration/public-status.test.ts` | F29 | なし |
| F47 | meta の定期の取得を、追跡に登録する。起動元を止める処理を、追跡の「待つ前に呼ぶ処理」に登録する | `platform/meta-cache.ts`、`platform/connect-resources.ts` | F46 | 終了のとき、meta の定期の取得が止まる時点が早まる（#776・#794） |
| F48 | IP の記録の DB 操作を `platform/database` へ移し、書き込みを追跡につなぐ。記録器を、資源の組が1つ持つ形にする（`http-app.ts` では作らない） | `composition/http-app.ts`、`platform/api-ip-log.ts`、`platform/connect-resources.ts`、`test/integration/api-ip-log.test.ts` と unit テスト | F45、F47 | 本番では、なし。同じ資源の組から作った複数のアプリは、記録済みの履歴を共有するようになる（テストだけに現れる） |
| F57 | 待たずに起動していた書き込みを、その場で待つ形にする（変換した鍵の保存、古い名前のロックの削除、`clean-remote-notes` のジョブのログと進捗） | `platform/user-keypair.ts`、`platform/instance-metadata.ts`、`platform/job-queue/clean-remote-notes.ts` | F39 | #776 の「待たずに起動していた書き込みを、待つ形に変える」の行 |
| F60 | Page の内容の、古い種類のブロックの変換（`migratePageContent`）と書き戻しを、`modules/page/read.ts` から、`platform/database` の表示用の読み取りへ移す（6.2）。書き戻しは、その場で待つ。移すのは、`pages/show` と詳細表示の1件の読み取り、一覧の2つ（`listPages`・`listLikes`）。Page の作成と更新は、`platform/database/page-write.ts` が、内容を新しい形に変換してから保存する（2026-12-22 決定）。作成の応答は、今と同じく、`insert` が読み直した行から作り、書き戻さない。いいねの操作が使う読み取りは、ID と作者だけを返す別の関数にする。変換は、ブロックの配列の中の、オブジェクトだけをたどり、形の合わない値（配列でない `children` など）は、そのまま残す（変換が、今は成功している保存、更新、削除を、失敗させないため。表示が失敗するのは、今と同じ）。更新と削除がロックして読む行は、内容を変換して返すが、書き戻さない。更新の入力に内容が無いときは、保存されている内容を書き換えない。削除の監査ログに残す行は、保存されている形のまま、別の項目で返す。あわせて、`renderPage` が作成日時を値で受け取る形と、`load` が材料を先に読み切る形にする（user-detail と page の両方が使うので、先に済ませる）。`modules/page/public.ts` から、変換の関数を外す。ページの待ち合わせを待っている7つの登録（`composition/pages-http.ts` が直接待つ `pages` と、`composition/user-detail.ts` を通して中継している `userMuteList`・`pinnedUsers`・`moderationLogs`・`adminUsers`・`abuseReports`・`userSearch`）から、ページの書き戻しの分を外し、中継だけの5件を消す。自分の処理も待っている2件（いいねの数の更新を待つ `pages`、監査と転送を待つ `abuseReports`）は残す。テストは、追跡ではなく、呼び出しの完了を待つ形にする。確かめること: 書き戻しに失敗しても読めること、古い形の内容で作成・更新した Page が新しい形で保存されること、内容の無い更新が保存されている内容を変えないこと、形の合わない値を含む内容の作成・更新・削除、削除の監査の行。参照ノートの件数の更新に失敗したとき、作成では Page が残り、更新と削除では、全体が元に戻ること（今と同じ） | `platform/database/pages.ts`、`platform/database/page-write.ts`、`modules/page/read.ts`、`modules/page/write.ts`、`modules/page/interactions.ts`、`modules/page/public.ts`、`composition/pages-http.ts`、`composition/user-detail.ts`、`composition/http-app.ts`、中継している `composition` の6ファイル、`test/unit/page/read.test.ts`、`test/unit/page/interactions.test.ts`、`test/integration/page-read.test.ts`、`test/integration/page-write.test.ts`、`idle` を直接呼んでいる `test/integration/user-detail.test.ts`・`user-mute-list.test.ts`。変換と、整形の形の直しで、2本に分けてよい | — | #776 の「待たずに起動していた書き込みを、待つ形に変える」の行と、F60 の行 |

- F44 が名前を替えるのは、機能の PR が1つずつ新しい窓口へ移る間、今の形の呼び出しが、そのまま動くようにするため。新しく書くコードは、`authorizeFacts` を使わない。機能の PR は、`authorizeFacts`、`readActor` の手書き、制限のポート、`limitGuest`、認可へ渡す直前に書いている `false` を、まとめて消す。`authorizeFacts` と `limitGuest` の項目そのものは、Z05 で消す。
- 認証の失敗に揃える（ユーザーが見つからないとき）のは、F43 の関数へつなぎ替える、各機能の PR（挙動の変更は、その PR に入る）。
- F28 は、関数を受け取って、「追跡に登録して始める」関数にして返す口も作る（3.24。後処理の UseCase を、開始元のポートの実装にするために使う）。
- F28 の unit テストは、処理を始める関数が同期の例外を投げた場合と、返した Promise が失敗した場合を、分けて確かめる（6.12）。機能の PR は、追跡へ移す処理ごとに、今、呼び出し元へ返っている例外が、返るままであることを確かめる（投稿の削除、リモートの投票、通報の転送の、Activity を作る処理を除く。「挙動を変えると決めた箇所」）。
- F39 の枠は、キューのイベントの購読も受け持つ（6.15）。ログを書く出来事、書く時点、試行回数の数え方が変わらないことを、unit テストで確かめる。
- F43 の評価の関数は、ポリシーを、最初の1項目を使う時点で、全項目まとめて計算する（5.9）。材料を読んで評価まで行う関数は、時刻を値で受け取る。時計のポートは受け取らない（5.12）。
- F56 が、レート制限の部品を、資源の組ごとに1回だけ作る形にすると、同じ資源の組から2つ目のアプリを作って、環境変数（`NODE_ENV`）の違いを試しているテストが成り立たなくなる（`test/integration/page-write.test.ts`、`test/integration/note-drafts.test.ts`、`test/integration/system-webhook-delivery.test.ts`。`test/integration/bubble-game.test.ts` と `test/integration/user-webhook-test-delivery.test.ts` にも、同じ資源の組で環境変数を替える箇所がある。ほかにもあれば、F56 で洗い出す）。設定ごとに資源の組を作る形に替える（8.3）。
- F43 と F56 は、キャッシュを通す経路と、トランザクションの接続で読む経路の両方を供給する。機能の PR は、3.23 のとおりに、最終の経路をつなぐ（今、DB から読んでいる箇所も、トランザクションの外なら、キャッシュを通す形に替える。サーバーの設定も同じ。#789）。今、経路が違う箇所を残して、後でつなぎ替えることはしない。
- 共通の関数を作る PR と、残った使う側を置き換える PR の対応:
  - 日付と ID の変換（5.17）、入力の検証器の生成: 関数は F35。使う側は、各機能の PR（投稿の入力は、note の段階3）。
  - JOIN した Renote を反応の取得元にする写し、絵文字の URL の解決: キャッシュは F62、関数は F36。使う側は、各機能の PR（`flash`・`flash-lists`・`gallery`・`gallery-lists`・`pages`・`clip-management`・`chat-rooms`・`invites`・`bubble-game`・`reversi-read`・`reversi-matchmaking`・`drive-files` の手書きを消す）。
  - ジョブの失敗のログ: 枠は F39。定期でない5つの処理器（`announcement-archive`・`deliver`・`ended-poll-notification`・`system-webhook`・`user-webhook`）は、それぞれの機能の PR。
  - stream の絞り込み: stream の PR。検索用の文字列の正規化: 関数は hashtag の PR。使う側は、それぞれの機能の PR。
- `modules` の直下のディレクトリのうち、機能の表に無いもの: `shared` は、F30 で無くなる。`access` は、F35・F40・F42・F44 が変える。`audit` は、F33 と F40 が変える。`mfm` は、変えない。
- F48 は、HTTP の停止が、受け付けた IP の記録の書き込みを待つことを変えない（F29 が足した待ちを使う）。記録器を閉じた後の記録を受け付けないことも保つ（閉じる時点と、タイマーを止める時点は、HTTP の停止から、資源の解放へ移る。HTTP が止まった後は、リクエストが届かないので、記録は始まらない）。記録済みの履歴と、履歴を消すタイマーは、資源の組が持つ（2026-12-20 に決めた。3.3 のとおりで、例外を足さない）。
  - 記録器は、`platform/connect-resources.ts` の組み立ての中で1つ作り、資源の組に載せる（F55 が、組み立てと一緒に `composition/create-runtime.ts` へ移す）。`http-app.ts` は、資源の組から受け取って、ミドルウェアへ渡すだけにする。`http-app.ts` の `ipLog` の待ち合わせの登録は、F48 で消す。
  - タイマーは、追跡に登録する処理を始めないので、追跡の「待つ前に呼ぶ処理」には登録しない。資源の解放のときに止める。worker の資源の組にも、使われない履歴と、`unref` 済みのタイマーができる（3.14 のとおり、役割ごとに資源を減らさない）。
  - 今のテスト「1時間ごとの履歴の消去の後も、DB の一意制約が効く」は、同じ資源の組から2つ目のアプリを作って、履歴が空の状態を作っている。履歴を共有する形では成り立たないので、2つ目の資源の組を作る形に替える。今は、同じユーザーと IP の行が、`createdAt` を含めて変わらないことを確かめている。2つ目のアプリから挿入が試みられたかは、確かめていない。2つ目の資源の組でも挿入が試みられることを、F48 で確かめる。
  - `http-app.ts` の `ipLog` の登録は、第3章の作業表が「最後に終わった課題が消す」としている11件のうち、F48 で先に消す1件。`test/integration/api-ip-log.test.ts` は、`closeHttp(server)` を直接呼んで、書き込みが待たれることを確かめている。F29 が足す「追跡を待つ」は、`closeHttp(server)` が待つ処理に含める。資源の解放のときにだけ待つ形にしない。
- F57 を土台に置くのは、鍵の読み取りが、投票・ピン留め・投稿・削除の配送から呼ばれ、メタデータの取得が、Actor の登録から呼ばれるため。先に待つ形にしておくと、これらの機能の PR が、連鎖を気にせずに、追跡へ移せる。
- F45 の後、`http-app.ts` は、機能ごとの登録（今の形）と、一覧（新しい形）の両方を持つ。機能の PR が、自分の登録を一覧へ移す。全部が移ったら、機能ごとの登録の書き方が無くなる。これは、共有するファイルを段階に分けて変える形で、両方の形に対応する口は足さない。

**接続と組み立ての分離、共有の部品の供給（#768）**

機能の PR は、共有の部品を `RuntimeResources` から名前で受け取り、状態か解放を持つ機能の生成関数を、`create-runtime.ts` から個別の引数で呼ばれる形に書く。そのために、接続と組み立ての分離までを、土台で済ませる（理由は、下の「#768 を土台に置く範囲」）。

| PR | すること | 触るファイル | 先に要る PR | 挙動の変更 |
| --- | --- | --- | --- | --- |
| F49 | 定期ジョブ6件の登録と、不要な登録の削除を、`platform/job-queue` の1つの関数にまとめる。呼ぶ位置は変えない（3.26） | `platform/connect-resources.ts`、`platform/job-queue/system-schedulers.ts` | F11〜F22、F29 | なし |
| F50 | 9つの部品（`internalEvents`・`channelFollowing`・`userMuting`・`channelMuting`・`systemWebhooks`・`avatarDecorations`・`meta`・`defaultRolePolicies`・`roleMaterials`）の組み立てを、定期ジョブの登録の後へ動かす。挙動の変更だけの PR にする | `platform/connect-resources.ts` | F49 | #768 の3点（起動に失敗したときの登録の有無、先に報告されるエラー、終了のときに閉じる順） |
| F51 | 組み立ての中に残る DB 操作（7件）を `platform/database` へ、内部イベントの発行（3件）を `platform` の関数へ、health の DB の確認を `platform/database` へ移す | `platform/connect-resources.ts`、`platform/database/user-webhook-management.ts`、`platform/database/delivery-recipients.ts`、`platform/database/note-activity.ts`、`platform/internal-events.ts`、`platform/health.ts`、`platform/database` に足す新しいファイル（インスタンスの件数の更新、health の確認）、`test/unit/health.test.ts`。DB 操作、発行、health で、分けてよい | F50 | なし |
| F52 | 生成関数が、値と解放処理を組にして返す形を決める（3.16、6.10）。購読を開く4つの部品（内部イベント、ロールの材料、ユーザーの webhook、アンテナ）を、その形にする。購読の完了を待つ前に、解放処理を受け取れること。内部イベントの購読を借りている部品は、自分の購読の解除とキャッシュの解放だけを行うこと | `platform/resource-scope.ts`、`platform/connect-resources.ts`、`platform/internal-events.ts`、`platform/role-materials.ts`、`platform/user-webhooks.ts`、`platform/note-antennas.ts` | F50 | なし |
| F61 | Redis の購読が切れている間の、メモリのキャッシュの扱いを揃える（6.17）。挙動の変更だけの PR にする。ロールの材料は、読み取りの前後の接続の確認（購読と、発行用の接続）をやめる。発行と、起動のときの確認は残す。サーバーの設定、アバターの飾り、チャンネルの関係、アンテナには、購読が切れたときに値を捨てる処理と、切れている間は、メモリを使わず、Redis の値も読まずに、DB から読む処理を足す。どのキャッシュも（webhook の2つを含む）、読み取りを始めた時点で購読が有効で、終わるまで切れなかったときだけ、値をメモリに入れる。今の webhook の2つは、切れている間に始めて、つながり直した後に終わった値を、メモリに入れる。チャンネルの関係の `get` も、切れている間は、`undefined` を返さずに、DB から読んだ集合を返す。`refresh` と削除は、切れている間も Redis に対して行う（期限の切れたミュートを消した後の書き直しが、これに頼る）。アンテナのキャッシュに、閉じた後の呼び出しの拒否を足す。基本ポリシーの更新が使う `meta.refresh` の値も、切れている間はメモリに入れない。サーバーの設定は、購読が切れていなくても、読み取りの途中で `metaUpdated` を受けたら、読んだ値をメモリに入れない（後から始めた読み取りが、先に値を入れていたときも同じ。設定を書き換えた操作の取り直しだけは、読み直す。6.17）。`test/unit/meta-cache.test.ts` は、本家の観測の JSON を書き換えず、通知を上書きする1件だけを、本家との違いとして、テストの側で分けて比べる。`docs/backend-next/upstream-findings` の UF-012（`packages/backend/src/core/MetaService.md` と `README.md` の表）の扱いを、「引き継がない」に替える。DB の読み取りは、すべてプライマリからにする（webhook の2つは、今もプライマリから読む。アンテナは、キャッシュが使う `active` と `followings` だけ。サーバーの設定は、行が無いときに作る処理を含むので、レプリカを設定した状態で確かめる）。期待値を変えるテストは、`test/integration/role-materials.test.ts` の2本、`test/integration/internal-events.test.ts` の再接続の1本、`test/unit/internal-event-consumers.test.ts` の2本（ロールの材料と、アンテナ）。閉じた後の拒否の確認は残す。購読の偽物に状態を足すだけで、期待値を変えないテストが、ほかにもある（`test/integration/channel-mute.test.ts`・`test/integration/expired-mutings.test.ts`・`test/unit/internal-event-source.test.ts` など）。直す文書は、`packages/backend-next/AGENTS.md`（「障害時のDBへの縮退運転を追加しない」）、`packages/backend-next/README.md`（Role材料キャッシュと、アンテナの段落）、`docs/backend-next/posting-contract.md`（アンテナの一覧と、フォローの一覧のキャッシュ。行番号で参照されているので、行を増やさない）、設計書の3つ（meta-cache の設計書は、古い読み取りが通知を上書きすることを認める文も替える。`docs/superpowers/specs/2026-10-15-misskey-backend-redesign-design.md`・`docs/superpowers/specs/2026-10-16-role-policy-update-design.md`・`docs/superpowers/specs/2026-11-15-meta-cache-design.md`）。どれも、「Redis のコマンドの失敗では DB へ切り替えない。購読が切れている間のキャッシュは、DB のプライマリから読む」と書き分ける。ロールの材料と、ほかの4つで、2本に分けてよい | `platform/role-materials.ts`、`platform/meta-cache.ts`、`platform/avatar-decoration-cache.ts`、`platform/channel-relation-cache.ts`、`platform/note-antennas.ts`、`platform/system-webhook-cache.ts`、`platform/user-webhooks.ts`、`platform/connect-resources.ts`、`composition/channel-follow.ts`（フォローの読み取り元を作っている）、上の文書とテストと、各キャッシュの unit テスト | F43、F47、F52、F53、F59 | 「挙動を変えると決めた箇所」の F61 の行 |
| F53 | 資源を作る側の、import の循環を解く。`openChannelFollowing` の引数を個別の引数にする。`user-mute.ts` と `channel-mute.ts` の HTTP への結線を、中身を変えずに、別のファイルへ分ける | `composition/channel-follow.ts`、`composition/user-mute.ts`、`composition/channel-mute.ts`、`composition/http-app.ts`、`platform/connect-resources.ts`（呼び出し元）、新しい結線の2ファイル、`user-mute.ts`・`channel-mute.ts` を直接 import するテスト | F11〜F22、F29、F34 | なし |
| F54 | 接続、起動の期限、取り消し、接続喪失の確認、解放を、`platform` の関数の契約に分ける（6.9）。組み立ては、まだ同じファイルの中で、その契約を使う | `platform/connect-resources.ts`、`platform/resource-scope.ts`、`platform/job-queue/runtime.ts` | F38、F47、F48、F51、F52、F61 | なし |
| F55 | 組み立てを、まとまったまま `composition/create-runtime.ts` へ移す。`platform` から `composition` への import（19行）が無くなる。`RuntimeResources` の型を、組み立ての戻り値から導く。`createRuntime` が logger を受け取れるようにし、起動ヘルパを、`createRuntime` を呼ぶ形に替える | `platform/connect-resources.ts`、`composition/create-runtime.ts`、起動ヘルパ、接続を直接呼ぶテスト12本 | F53、F54 | なし |
| F56 | 共有の部品（ID の生成器、時計、トークン認証、認可材料の読み取り、レート制限、監査のポート、追跡）を、1回だけ作って `RuntimeResources` に載せる。差し替えの引数と、反映し忘れを検出する unit テストを作る。起動ヘルパから、差し替えの引数を渡せるようにする（3.9、3.12、3.15） | `composition/create-runtime.ts`、`composition/http-app.ts`、`composition` に足す共有の部品のファイル、起動ヘルパ、新しい unit テスト | F43、F45、F55 | なし |
| F59 | 内部イベントの名前と本体の型を、`platform/internal-events.ts` に1つ宣言する（6.11）。名前と本体の項目は、本家の `InternalEventTypes` に合わせる。宣言するのは、今のコードが出すか、受け取る名前。F51 が作る発行の関数を、その型にする。受け取る側の `onInternal` は、名前だけをその型にし、本体の項目は、確かめる前の値（`unknown`）として受け取る。ロールの定義の変更の通知（`role-definitions-changed`。専用の発行先を使い、`onRoleChange` で受け取る）の型も、分けて宣言する。設定の更新（`metaUpdated`）を出す関数を作る。名前、本体、発行先、包みは、変えない。受け取る側が、本体を実行時に確かめている処理も、変えない。確かめずに型のキャストで読んでいる `meta-cache.ts` には、`after` がオブジェクトであることの確認を足す。宣言に無い名前を、実行時に捨てる処理は足さない（`test/integration/antenna-read.test.ts` が、テスト専用の名前を、`onInternal` で待っている）。変更の種類ごとの出す関数は、それぞれの機能の PR が作る。それまで、名前を文字列で受け取る `publishInternalEvent` を残す。受け取る側のテストと偽物も直す（`test/unit/internal-events.test.ts`、`test/unit/internal-event-consumers.test.ts` など） | `platform/internal-events.ts`、受け取る側の9ファイル（`platform/avatar-decoration-cache.ts`・`channel-relation-cache.ts`・`channel-follow-cache.ts`・`channel-mute-cache.ts`・`meta-cache.ts`・`note-antennas.ts`・`role-materials.ts`・`system-webhook-cache.ts`・`user-webhooks.ts`） | F51、F52 | なし |

- F50 の確認では、発行用の接続は成功し、購読の側だけが失敗する条件を作る（発行用の接続も、購読と同じ Redis の設定を使うので、Redis の全体を止めると、順を変える前と同じ結果になる）。
- F52 が形を変えるのは、4つの部品だけ。ほかの生成関数（今は、返した `close` を登録する形が21）は、機能の PR が、自分の生成関数を切り出すときに揃える。共有の土台に残るものは Z01 が揃え、全部が揃ったことを Z01 が確かめる。
- F52 で、追跡を待つ位置を確かめる。資源の解放は、登録の逆の順に行われる。追跡を最初に登録するだけでは、待つ位置が後ろになりすぎる（6.14 の順: 起動元を止める → 追跡を待つ → 集計の最後の書き出し、キャッシュと接続の解放）。
- F55 の後、`create-runtime.ts` には、機能の組み立てが、まとまったまま残る（3.6 を満たさない途中の形）。状態か解放を持つ機能の PR が、自分の分を `<機能>.ts` へ切り出す。全部が切り出されたら、残りを仕上げの Z01 が片付ける。
- F56 は、`create-runtime.ts` に集まった、ID の生成器などの重複した生成を、共有の部品に置き換える。各機能のファイルの中の重複は、機能の PR が消す。
- F56 の後、worker の unit テストと `test/helpers/backend-http-fixture.ts` の、偽の `resources` には、共有の部品が無い。型では検出されないので（`as unknown as RuntimeResources`）、共有の部品を使い始める PR が、偽物に足す。

**#768 を土台に置く範囲**

2026-12-20 に、コードで確かめた。

- 共有の部品を、`connectResources` が返った後に `create-runtime.ts` で作って足すだけでは、足りない。HTTP だけで使う機能は、それで最終形にできる。状態か解放を持つ機能（`openUserMuting` など）は、`connectResources` の中で作られるので、後から作った共有の部品を渡せない。後から足した資源は、同じ解放の一覧と、同じ起動の期限に入れられない（解放の一覧は、閉じ始めた後の登録を拒む。起動の期限は、`connectResources` が返った時点で終わる）。
- そのため、接続と組み立ての分離（F54・F55）までを、土台に置く。仕上げに残るのは、残った共有の土台をまとめることと、migration の確認の後の初期化をまとめることだけ。
- 起動の順の変更（F50）は、分離より先に、今の `connect-resources.ts` の中で行う。9つの部品の組み立ては、ジョブキューを使わず、定期ジョブの登録も、9つの部品を使わないので、動かすだけで済む。分離の PR（F54・F55）は、順を変えない。
- `composition` の8ファイルを `modules` へ移す作業と、HTTP 以外の9ファイルの追跡の置き換え（第3章の作業表の「ファイルごとの行き先」）は、機能の PR が行う。

### 機能

1つの機能（`modules` のディレクトリ）につき、1本の PR で、その機能のファイルを規約の最終形に書き直す。対象は、`modules/<機能>`、`composition` と `http` の、その機能のファイル、`platform/database` と `platform` の、その機能だけが使うファイル。

- 「ファイル」は、調査で、変えると分かった既存の `src` のファイルの数。新しく作るファイルと、テストは含まない。
- #772 を持つ機能には、「挙動を変えると決めた箇所」の #772（認可の窓口）の行と、#789 の行も当てはまる。設定か、作者・ユーザーの表示を読む機能には、#789（設定と、表示用のロール）の行も当てはまる。「挙動の変更」の列には、機能に固有の違いだけを書く。
- 「課題」は、その PR が進める課題。機能の PR は、その機能の分の #768（共有の部品と資源を、名前を指定して受け取る）、#770（定義を配列で返す）、#771（定義を `http` へ移す、ファイル名を揃える、DB 操作を `platform/database` へ移す、待ち合わせを追跡へ移す）、#772、#773（`public.ts` を公開する名前だけにする）、#775、#776、#777 を、まとめて済ませる。
- 「挙動の変更」は、上の「挙動を変えると決めた箇所」のどれにあたるか。「基準時刻」は #775 の行、「認証失敗」は #776 の「ユーザーが見つからないときの応答」の行を指す。
- 順は、表の上から。「どの順でもよい機能」の中は、並べて進めてよい。
- 例外の一覧の、自分の機能の行は、その PR で消す。`http-app.ts` の、自分の待ち合わせの登録も、その PR で消す。
- 待ち合わせの登録を消す PR は、その処理を待っているテストを、同じ PR で、追跡を待つ形に替える（8.5）。`drainHttpAppWork` は、追跡に登録した処理を待たない。テストを替えないと、テストが、処理の完了の前に結果を読む。呼び出しの中で完了を待つ形に替えたとき（F57、F60）は、追跡ではなく、呼び出しの完了を待つ。
- 生成関数を切り出した PR は、差し替えの引数、すべてのキーを差し替えるテスト（3.15）を合わせて直し、要らなくなった `vi.mock` を消す。
- ポリシーの評価を、値を使うときに行う形に替える PR は、今、ポリシーを使わない操作でも先に計算している箇所を、操作ごとに確かめる（note-personal-state と chat に、その形がある）。変わるのは、保存されたポリシーが壊れている場合の応答だけであることと、変わった後の応答が本家と同じになることを、操作ごとに確かめて、PR に書く（「挙動を変えると決めた箇所」の #772 の行）。本家と違う側に変わる操作が見つかったら、その PR を止めて、方針を決める。
- 状態か解放を持つ機能（channel、user-mute、channel-mute、system-webhook、avatar-decoration、role、announcement、user-webhook、url-preview、federation、search、note、push-registration、chart、note-personal-state、antenna など）の PR は、F55 が `create-runtime.ts` へ移した組み立てから、自分の分を `<機能>.ts` へ切り出す。`create-runtime.ts` には、その関数の呼び出しと、解放の登録だけを残す。
- 複数の機能が同じ共有のファイル（`composition/http-app.ts`・`composition/create-runtime.ts`・`composition/queue-workers.ts`・`composition/note-routes.ts`・例外の一覧）を変える。`note-routes.ts` は、ノートのほかに、投票のおすすめやタイムラインの経路も登録している。それぞれの PR が、自分の経路を、今の登録から、共通ルータの一覧へ移す。それぞれの PR は、自分の機能の行だけを変え、並べ替えない。`create-runtime.ts` の解放の登録の順は、終了のときの動作そのものなので、競合を解くときに、機械的に並べ替えない。

**先に行う機能**

| 機能 | ファイル | 課題 | 挙動の変更 | 注意 |
| --- | --- | --- | --- | --- |
| role | 26 | #768 #770 #771 #772 #773 #775 #776 #777 | 基準時刻。知らせる処理の失敗のログ（#776） | 3段階に分ける（下の「段階に分ける機能」）。規約が基準の形にしている機能なので、最初に行う |

**どの順でもよい機能**

| 機能 | ファイル | 課題 | 挙動の変更 | 注意 |
| --- | --- | --- | --- | --- |
| abuse-reports | 3 | #768 #770 #771 #772 #773 #775 #776 #777 | 基準時刻。転送の Activity を作る処理の失敗の扱い（#776） | 転送の Activity（`renderFlag`）と、配送のジョブの投入を、`modules/federation` の後処理の UseCase へ移す（5.15）。通報の UseCase は、送信元のユーザーの ID、対象の URI と宛先、コメントと、失敗のログに要る通報の ID を、値で渡す。Activity の ID の乱数は、後処理が、ポートで受け取る。失敗のログの名前と項目は、変えない |
| account-email | 5 | #768 #770 #771 #772 #773 #775 #777 | 基準時刻 | 組み立てと結線を、1ファイルにまとめる（3.2） |
| ad | 3 | #768 #770 #771 #772 #773 #775 #776 #777 | 基準時刻 | — |
| admin-stats | 3 | #768 #770 #771 #772 #773 #775 #776 #777 | 基準時刻 | — |
| admin-users | 3 | #768 #770 #771 #772 #773 #775 #776 #777 | 基準時刻 | `admin/show-user` は、権限とポリシーを、共通の関数（`role()`）で求める。返すロールと割り当ての行は、別のポートで、`platform/database` のアダプタが DB から読む（3.23） |
| announcement | 11 | #768 #770 #771 #772 #773 #775 #776 #777 | 基準時刻、認証失敗 | 作成の通知を、追跡へ移す（既読の発行は、F29 が済ませている）。保管のジョブを含む（組み立ては、`announcement-archive` の名前で新しく分ける） |
| antenna | 7 | #768 #770 #771 #772 #773 #775 #776 #777 | 基準時刻、認証失敗。終了のとき、アンテナのキャッシュの購読が止まる時点が早まる（#776・#794） | `platform/note-antennas.ts` を含む。同じ購読を、投稿の後の処理（note）が使う |
| avatar-decoration | 8 | #768 #770 #771 #772 #773 #775 #776 #777 | 基準時刻。壊れたポリシーのとき、root でない管理者が 500 になる（#772 認可の窓口） | — |
| avatar-images | 3 | #773 #777 | なし | — |
| bubble-game | 3 | #768 #770 #771 #772 #773 #775 #776 | 基準時刻 | — |
| chat | 3 | #768 #770 #771 #772 #773 #775 #776 #777 | 基準時刻、認証失敗。保存されたポリシーが壊れている場合の、エラーの違い（#772） | `readMoved` を無くす（第5章の作業表 5.9）。`chat-rooms-http.ts` の例外の行も消す |
| clip | 8 | #768 #770 #771 #772 #773 #775 #776 #777 | 基準時刻、認証失敗。末尾の送信タイマーを取り消す時点が遅れる（#771） | タイマーを、追跡の「遅らせて起動する」へ移す |
| emoji | 12 | #768 #770 #771 #772 #773 #775 #776 #777 | 基準時刻。壊れたポリシーのとき、root でない管理者が 500 になる（#772 認可の窓口） | 公開の読み取りと、管理の操作を含む。`platform/actor-emoji-cache.ts` の DB 操作を分けるのは、federation の段階2 |
| external-resources | 3 | #768 #770 #772 #773 #775 #776 | 基準時刻 | 読み取りの回数を本家の観測値と比べているテスト（`test/unit/external-resources-composition.test.ts`）は、差し替える対象を、共通の関数に替える |
| flash | 6 | #768 #770 #771 #772 #773 #775 #776 #777 | 基準時刻 | — |
| gallery | 7 | #768 #770 #771 #772 #773 #775 #776 #777 | 基準時刻 | — |
| hashtag | 6 | #768 #770 #773 #775 #776 #777 | なし | 一覧の操作を `hashtag-catalog` へ分け、`hashtag` を葉にする（5.23）。`hashtag` は、投稿（note）と、連合のユーザー（federation）が使う、正規化とランキングの型を持つ。note と federation の最初の段階より先に行う |
| invite | 5 | #768 #770 #771 #772 #773 #775 #776 | 基準時刻。壊れたポリシーのとき、root でない管理者が 500 になる（#772 認可の窓口） | — |
| moderation-logs | 3 | #768 #770 #771 #772 #773 #775 #776 #777 | 基準時刻 | F33 が `modules/audit` から分けた、監査の一覧 |
| note-draft | 8 | #768 #770 #771 #772 #773 #775 #776 #777 | 基準時刻。本番以外でも、係数のためにロールの材料を読む（#772 レート制限） | 予約の解除と再登録の順を保つ |
| note-personal-state | 5 | #768 #770 #772 #773 #775 #776 #777 | 基準時刻。`notes/favorites/create` の判定の順が、本家と同じになる（#772）。保存されたポリシーが壊れている場合の、エラーの違い（#772）。資格の無い呼び出しの制限（#772 レート制限） | お気に入りの実績（`composition/favorite-achievements.ts`）を含む。実績の手順は、後処理の UseCase として `modules/note-personal-state` へ、DB 操作は `platform/database` へ移す（5.5）。実績の通知が、note の投稿の後の処理と連鎖するなら、note の「投稿の後の処理」の段階と同じ PR にする |
| note-state-read | 3 | #768 #770 #772 #773 #776 #777 | 認証失敗 | リアクションの絵文字を、キャッシュから読む（6.8）。`test/integration/note-state-read.test.ts` は、絵文字を消して入れ直すが、同じ名前を2回は使わないので、期待値も名前も変えない |
| note-translate | 4 | #768 #770 #772 #773 #775 #776 | 基準時刻 | — |
| pinned-users | 2 | #768 #770 #771 #773 #775 #776 | 基準時刻 | — |
| poll-recommendation | 5 | #768 #770 #772 #773 #775 #776 | 基準時刻、認証失敗 | — |
| promo | 4 | #768 #770 #772 #773 #775 #776 #777 | 基準時刻 | — |
| public-status | 3 | #768 #770 #773 #775 #776 | 基準時刻 | ping が記録する値に、基準時刻が入らないことを確かめる |
| push-registration | 3 | #768 #770 #771 #772 #773 #775 #776 | 基準時刻、認証失敗 | 追跡へ移すのは、待たずに呼ぶ更新だけ。キャッシュが、通常の取得と更新を、閉じるときに待つ形は残す（6.13） |
| queue | 8 | #768 #770 #772 #773 #775 #776 | 基準時刻 | キュー管理用の接続は、資源にしない（3.3）。`processes/http.ts` の停止が「受付を止める → 追跡を待つ → キュー管理用の接続を閉じる」の順であることを確かめる（追跡を待つ処理は、F29 が足す）。キューの統計（`platform/queue-stats.ts`）を `platform/job-queue` へ移す |
| registry | 3 | #768 #770 #771 #772 #773 #775 #776 #777 | 認証失敗 | — |
| retention | 5 | #768 #770 #771 #773 #775 #776 #777 | なし | 集計のジョブを含む |
| search | 9 | #768 #770 #771 #772 #773 #775 #776 | 基準時刻 | ユーザーの検索と、ノートの検索の、拒否の条件の違いを保つ。`platform/search-index.ts` は、この PR が扱う。追跡へ移すのは、設定の更新だけ。索引への追加と削除を、呼び出し元が待つ形は残す |
| stats | 2 | #770 #771 #773 #775 #776 | なし | — |
| system-webhook | 6 | #768 #770 #771 #772 #773 #775 #776 #777 | 基準時刻 | ジョブの組み立てを、`composition/queue-workers.ts` から `composition/system-webhook-deliver-job.ts` へ分ける。配送のジョブの手順（送信、状態の記録、再試行するかの判断）を、`platform/job-queue/system-webhook.ts` から `modules/system-webhook` へ移す（6.15。守ることは、第6章の作業表の「直すときに守ること」）。送る本文とヘッダの全部（`User-Agent` と `Content-Type` を含む）を、1つの純粋な関数で作る（5.15） |
| test-controls | 2 | #770 #771 #773 #775 #776 | なし | `metaUpdated` は、F59 が作る関数で出す（6.11）。設定の読み直し、発行の完了を待つ、失敗を記録する、1秒待つ、の順を変えない |
| user-list | 5 | #768 #770 #771 #772 #773 #775 #776 #777 | 基準時刻、認証失敗 | — |
| user-memo | 4 | #768 #770 #772 #773 #775 #776 #777 | 認証失敗 | — |
| user-pins | 4 | #768 #770 #771 #772 #773 #775 #776 #777 | 基準時刻、認証失敗。ピン留めの上限の判定で、時計を読む位置（#775） | ピン留めの上限は、UseCase が、上限を読む直前に時計を読んで、値で渡す形に替える（5.12） |
| user-relation | 3 | #770 #772 #773 #776 | 認証失敗 | — |
| user-webhook | 6 | #768 #770 #771 #772 #773 #775 #776 #777 | 基準時刻、認証失敗 | ジョブの組み立てを、`composition/queue-workers.ts` から `composition/user-webhook-deliver-job.ts` へ分ける。配送のジョブの手順（送信、状態の記録、再試行するかの判断）を、`platform/job-queue/user-webhook.ts` から `modules/user-webhook` へ移す（6.15。守ることは、第6章の作業表の「直すときに守ること」）。送る本文とヘッダの全部（`User-Agent` と `Content-Type` を含む）を、1つの純粋な関数で作る（5.15）。webhook の数の上限は、UseCase が、上限を読む直前に時計を読んで、値で渡す形に替える（5.12。時計を読む位置が変わる。#775） |
| nodeinfo、user-feeds、public-documents、server-stats、web、url-preview | 3、3、2、1、1、1 | #768 #773 #776 #777 | なし | 小さいので、まとめて1本か2本の PR にしてよい。nodeinfo は、`http/nodeinfo-api.ts` が組み立てている `links` と `version` を、`modules` が完成形で返す形にする（4.11。キャッシュの持ち方は変えない） |

**続けて行う機能**

同じ手順や同じ部品を、複数の機能が使う。まとまりの中は、書いた順に、続けて行う。

| 機能 | ファイル | 課題 | 挙動の変更 | 注意 |
| --- | --- | --- | --- | --- |
| user-mute | 6 | #768 #770 #771 #772 #773 #775 #776 #777 | 基準時刻、認証失敗。期限の切れたミュートを消すジョブが終わる時点（#771） | F53 が分けた結線を、最終形に直す。期限の切れたミュートを消してから、キャッシュを更新するまでの手順の置き場を、channel-mute と揃える。期限の切れたミュートを消すジョブは、消した後のキャッシュの更新を、ジョブの中で待つ形にする（6.12 の「待てる処理は、その場で完了を待つ」。順と、待つ位置は、「挙動を変えると決めた箇所」の #771 の行）。今は、更新を待たずに始め、worker が `userMuting.idle()` で待っている（`composition/queue-workers.ts`）。この PR で、ジョブ（`composition/expired-mutings-job.ts`）の、ユーザーの側の待ちを足し、`queue-workers.ts` の `system` の待ちから `userMuting.idle()` を外す。直すテストは、`test/unit/composition/queue-workers.test.ts`、`test/unit/worker-startup.test.ts`、`test/unit/user-mute.test.ts`（期限切れの削除の後で、更新を解放している箇所）、`test/integration/expired-mutings.test.ts`（今は、ジョブの後に `idle()` を別に呼んでいるので、ジョブ自身が待ったことを確かめていない）。更新を止めている間はジョブが終わらないこと、更新が失敗してもジョブが成功することを確かめる。HTTP の操作の後の更新は、今の待ち方を保つ。`mute` の更新は、待たずに始めるままにして、追跡へ移す。`renote-mute` の更新は、今と同じく、その場で待ち、失敗を呼び出し元へ返す |
| channel-mute | 6 | #768 #770 #771 #772 #773 #775 #776 #777 | 認証失敗。期限の切れたミュートを消すジョブが終わる時点（#771） | user-mute の後。F53 が分けた結線を、最終形に直す。期限の切れたミュートを消すジョブ（`composition/expired-mutings-job.ts`）は、この PR で扱う。ジョブの後のキャッシュの更新は、user-mute と同じく、ジョブの中で待つ形にして（チャンネルの側の待ちを足す）、`queue-workers.ts` の `system` の待ちから `channelMuting.idle()` を外す。user-mute と同じテストと、`test/unit/channel-mute.test.ts` を直す |
| channel | 10 | #768 #770 #771 #772 #773 #775 #776 #777 | 基準時刻、認証失敗。終了のとき、チャンネルの関係のキャッシュの更新が止まる時点が早まる（#776・#794） | channel-mute の後。`platform/channel-relation-cache.ts` を含む（ミュートとフォローの両方のキャッシュが使う） |
| reversi | 12 | #768 #770 #771 #772 #773 #775 #776 #777 | 基準時刻、認証失敗。対局のキャッシュに、対局者の行を入れない（#777） | 2段階に分ける |
| stream | 12 | #768 #771 #772 #773 #776 #777 | なし | reversi の後。`platform/database/streaming-timeline-policies.ts` は、公開のタイムラインの HTTP（note の段階6）も使っている。この PR で、ロールの材料、基本ポリシー、未ログインの人に見せる範囲（`streaming.ts`）を、キャッシュを通す形に替え（3.23）、HTTP の側の挙動も、その時点で確かめる。`platform/database/streaming.ts` が自分で作っている認証器を、共有の部品に替える。届いたイベントの包みを `platform` で解き、`modules/stream` が、発行先の名前の文字列ではなく、流れの種類と ID で受け取る形にする（5.15。対象と守ることは、第5章の作業表 5.15） |
| drive | 17 | #768 #770 #771 #772 #773 #774 #775 #776 #777 | 基準時刻。保存されたポリシーが壊れている場合の、エラーの違い（#772）。段階1で、資格の無い呼び出しの制限（#772 レート制限）と、作者の名前の、URL が空の絵文字と、`名前@ホスト` の形の絵文字の扱い（6.8） | 2段階に分ける。添付されたノートの一覧（`modules/drive/attached-notes.ts`）は、段階2で note へ移す |

**最後に行う機能**

ノートと連合は、互いの処理を呼び合う。この表の中は、機能の順ではなく、段階の順で進める: federation の段階1・2 → user-detail、page → note の段階1〜4 → chart、notification → note の段階5〜7 → federation の段階3〜6 → maintenance。

| 機能 | ファイル | 課題 | 挙動の変更 | 注意 |
| --- | --- | --- | --- | --- |
| note | 71 | #768 #770 #771 #772 #773 #774 #775 #776 #777 | 基準時刻、認証失敗。共通ルータへ移すパスの、想定外の例外の扱い（#770）。削除と投票の Activity を作る処理の失敗の扱い（#776）。段階3で、資格の無い呼び出しの制限（#772 レート制限）と、`notes/create` の不正な入力の応答の項目の並び（#776） | 7段階に分ける。hashtag、antenna、drive と、federation の段階2の後 |
| chart | 6 | #768 #770 #771 #773 #775 #776 | 共通ルータへ移す5パスの、想定外の例外の扱い（#770） | note の「投稿の後の処理」の段階の後。ジョブの組み立てのファイルを、`chart-clean` に改名し、`chart-resync` を `queue-workers.ts` から分ける（3.1） |
| notification | 4 | #768 #773 #776 #777 | なし | 投票の終了の通知。note の「投票」の段階の後。ジョブの組み立てのファイルを、`notification-poll-ended` に改名する（3.1） |
| federation | 48 | #768 #770 #771 #772 #773 #774 #775 #776 #777 | 基準時刻。整形に失敗する行があるときの読み取り（段階3・段階4） | 6段階に分ける。hashtag の後。段階3より後は、note の段階1の後 |
| user-detail | 3 | #768 #771 #772 #773 #775 #776 #777 | 移行先が未登録のときの `movedTo` | role と、federation の段階1の後（登録の後に始まる、連合先の登録、件数の増加、メタデータの取得、タグの更新が、先に追跡へ移っている必要がある。連鎖の決まりは、第3章の作業表）。ファイルの数は、詳細表示の分だけ。ほかに、詳細表示を使う6つの UseCase（`modules/admin-users/public.ts`・`search/users.ts`・`pinned-users/public.ts`・`user-mute/list.ts`・`abuse-reports/public.ts`・`audit/read.ts`）と、その結線、テストの偽物を直す。詳細表示は、`modules/user-detail` の共通の手続きにし（5.1）、6つの UseCase が、材料を読むポートと、登録を始めるポートを渡す。Person を取得して登録する手順（`composition/user-detail.ts` の `resolvePerson`）を、`modules/federation` の後処理の UseCase にする（5.5）。後処理は、保存済みかをもう一度確かめ、取得、トランザクションでの登録、登録の後の手順を行う。値は返さない。`platform/database/user-detail.ts` は、保存済みのユーザーだけを読み、見つからない移行先の URI（自分のサーバーのものを除く）を、材料と一緒に返す。照会そのものの失敗は、今と同じく `null` にし、登録は始めない。表示の手続きは、材料を読み切った後、整形の前に、その URI を、待たずに始めるポートに渡す（5.16）。始める単位は、今と同じく、ユーザーごと。同じ移行先をまとめることも、同時に始める数の上限も、足さない。`test/integration/user-detail.test.ts` は、相手のサーバーの応答を止めていても最初の表示が `null` で終わることと、追跡の完了を待った後の表示に ID が入ることを確かめる。404 と、登録の失敗の確認も、追跡の完了を待ってから、保存結果、登録の後の手順、ログを見る。ピン留めの Page は、`platform/database/user-detail.ts` が、F60 の読み取りの関数で材料を読み、`renderPage` で整形する形にし、`composition/user-detail.ts` が `pages.pack` をつなぐ経路をやめる（5.16、6.5。Page が見つからないときの失敗は、変えない） |
| page | 10 | #768 #770 #771 #772 #773 #775 #776 #777 | 基準時刻、認証失敗。作者の名前の、URL が空の絵文字と、`名前@ホスト` の形の絵文字の扱い（6.8） | user-detail の後。`modules/page/read.ts` の `pack` と `packMany` を、書き込みの無い、共通の手続きに直す（5.16。ポートは、読み取り・一覧・書き込みの UseCase が渡す）。一覧は、全件の材料を読み切ってから、整形する。戻り値の中身は変えない。いいねの数の更新を、追跡へ移し、`pages` の待ち合わせの登録を消す |
| maintenance | 7 | #768 #771 #773 #776 | なし | 保守のジョブ。ジョブの組み立てのファイルを、`maintenance-clean-remote-notes`・`maintenance-daily-cleanup` に改名する（3.1）。期限の切れたミュートを消すジョブは、channel-mute の PR で扱う。配送のジョブ（`composition/deliver-job.ts`）は、federation の段階2で扱う |

**段階に分ける機能**

1本の PR では大きすぎる機能は、段階に分ける。1つの段階が、1本の PR。同じファイルを2つの段階で変えないように、段階は、ファイルのまとまりで切る。例外は、複数の機能が使う発行口（`platform/posting-stream.ts`）と、下の表の「注意」に書いた共有のファイルで、それぞれの PR が、自分の分だけを直す。

| 機能 | 段階 | 対象 | 注意 |
| --- | --- | --- | --- |
| role | 1 | 組み立て（`composition/role.ts`・`role-crud.ts`・`role-unassign.ts`）を `role-http.ts` にまとめ、評価のセッション（`withEvaluation`）をやめる。トランザクションの外で判定する操作は、判定の時刻を、引数の `now` で受け取る形にする。トランザクションの中で認可する4操作（作成・削除・更新・割り当ての解除）は、UseCase が、認可を呼ぶ直前に、時計のポートで読んで、値で渡す（5.12。読む位置が、材料を読んだ後から、読む前へ移る）。`roleCreated`・`roleDeleted`・`userRoleUnassigned` の名前と本体は、`platform` の出す関数へ移し、UseCase のポートは、ロールや割り当てを受け取る形にする（6.11）。`role-definitions-changed` の名前と本体（`crud.ts`・`update-role.ts`・`update-contract.ts`）も、同じ形で移し、ポートはロールの ID を受け取る。自分のプロセスのキャッシュを捨てる、専用の通知、共通の内部イベント、の順と、更新では共通の内部イベントを出さないことは、変えない | 今の UseCase は、判定の時刻を、評価のセッション（`evaluation.atMs`）から読んでいる。セッションをやめることと、時刻を引数にすることは、分けられない。15ファイルを超えてよい。評価のセッションを通す形と、通さない形を、並べて持たない。引数に替えるのは、認可の評価に使う時刻だけ。更新と解除の記録の時刻と、解除のときの、割り当ての期限の判定に使う時刻は、今と同じ位置で読む |
| role | 2 | 応答の整形を、`modules/role` へ移す | 段階1と同じファイルを変えない範囲に限る。限れないなら、段階1に入れる |
| role | 3 | 基本ポリシー（`composition/default-role-policies.ts`）の、DB・発行・監査を分ける。`metaUpdated` と `policiesUpdated` の名前と本体は、`platform` の出す関数へ移す（6.11。`metaUpdated` は、F59 が作る関数を使い、設定を書き換える実装が、待たずに出す。`policiesUpdated` は、今と同じく、読み直した後のポリシーで出す）。更新の前と後の設定の読み直しは、キャッシュの取り直しに替える（6.4）。プライマリから読むために開いているトランザクションと、`refresh` に読み取りの関数を渡す口は、無くす（F61 の後は、キャッシュがプライマリから読む）。`test/unit/meta-cache.test.ts` の、`refresh` の確認も直す。`RuntimeResources` から `defaultRolePolicies` を外す | `composition/role-http.ts` は、段階1と段階3の両方が変える |
| drive | 1 | フォルダと、一覧・使用量 | `composition/drive-files-http.ts` は、一覧・使用量と、段階2の対象を、1か所で登録している。段階1は、自分の経路だけを、共通ルータの一覧へ移す。フォルダの側の、認可の材料の読み取り（`platform/database/drive-folders.ts`）は、段階2の経路も使っている。段階1で変え、段階2の経路の挙動も、その時点で確かめる。作者の絵文字を、キャッシュから読む形に替えると（`platform/database/drive-files.ts` の `preload`）、段階2の1件の表示の応答も、この時点で変わる |
| drive | 2 | ファイルの読み取り・更新・一括の移動、添付されたノートの一覧を note へ移す、共通のエラーの理由 | `DriveFileError` は、読み取り・更新・添付されたノートの一覧が共有している。理由と、HTTP の応答の表を、同じ PR で変える |
| reversi | 1 | WebSocket のコマンドの振り分けを `modules/stream/reversi.ts` へ移す。組み立てと待ち合わせは変えない | — |
| reversi | 2 | 追跡、3秒後に対局を始めるタイマー、対局のキャッシュの形、残りの操作 | キャッシュを書く箇所が、その書き込みの待ち合わせも持っているので、追跡とキャッシュの形を、同じ PR で変える。キャッシュに対局者の行がある古い値を読んだときに、ID から読み直すことを確かめる。まだ発火していないタイマーは、今と同じく、WebSocket の停止のときに、個別に取り消す（取り消す時点を変えてよいのは、clip だけ）。停止の後のコマンドは、受け付けない。段階1を切り出せないなら、1本にまとめる |
| note | 1 | 投稿の後の手順の5ファイル（`composition` の `posting-antennas.ts`・`posting-featured.ts`・`posting-hashtags.ts`・`posting-timelines.ts`・`posting-role-timelines.ts`）を `modules/note` へ移す。`platform/note-post-save.ts` の、後の処理をまとめて始め、失敗を集める手順（`createNotePostSaveWork`）も、後処理の UseCase として `modules/note` へ移す（5.1、5.5）。`posting-search.ts` と、`posting-notifications.ts` の読み取りを、`platform/database` へ移す。同じファイルの、通知を保存した後の手順（`afterNotificationSaved`。発行してよいかの判断、材料の読み取り、整形、発行）は、後処理の UseCase として `modules/note` に置き、投稿の後の処理と、投票終了のジョブ（`composition/poll-ended-job.ts`）が、ポートで呼んで完了を待つ（5.5）。連合先の投稿数（`platform/note-instance-counts.ts`）と、チャンネルの集計（`platform/database/note-post-save-counts.ts`）は、設定を見る、連合先を登録する、初投稿だけ数える、の判断と手順を `modules` の後処理の UseCase へ移し、個々の読み書きと、まとめ書きのタイマーを `platform` に残す（5.1、6.13）。投稿と削除の後の処理の起動を、追跡へ移す | 追跡へ移すのは、投稿と削除の後の処理を起動する単位。その中で順に待っている処理（通知の保存と発行、索引への追加）と、失敗のまとめ方（`DiagnosticError` の code と、失敗した処理の名前の一覧を含む）、処理を始める順は、変えない。テストが多い（投稿が23本、削除が14本）。15ファイルを超えるなら、投稿と削除で分ける。`posting-note-charts.ts` は chart、`posting-websocket.ts` は stream の PR が扱う |
| note | 2 | 保存したノートと、関連する行の、業務の型 | — |
| note | 3 | 投稿、削除、Renote の解除（共通ルータへ移す、入力、認可、時刻、監査） | 投稿の削除の説明（`docs/backend-next/posting-contract.md` の「現在のDB材料で評価する」）を、3.23 に合わせて直す（行番号で参照されているので、行を増やさない）。入力の専用の検証を、共通の `compileInput` に替える（5.11）。`http/api-endpoint.ts` に、想定外の失敗のログへ、定義ごとの項目（保存済みのノートの ID）を足す口を足す。削除の Activity（`renderDeletedNoteActivity`）は、`composition/note-routes.ts` のポートをやめ、`modules/federation/note-deletion.ts` の後処理の中で作る（5.15）。UseCase は、消すノートと、判定に使った時刻を、値で渡す。元の投稿の読み取り（`readRenote`）は、UseCase に残す（読み取りに失敗したら、今と同じく、削除を止める。見つからなければ、今と同じく、`Delete` を作る）。配送は、今と同じく、ノートを消す前に始める。`published` の時刻は、渡された値のまま。Activity を作れなくても、ノートを消す。`test/unit/note/delete-note.test.ts` の、Activity を作れないときに削除へ進まないことの確認は、配送の失敗がログに出て、ノートが消えることの確認に替える（公開範囲が「指定」の、本文の無いリノートで確かめる） |
| note | 4 | 投票 | `pollVoted` の名前を、`platform/posting-stream.ts` から、投票の UseCase へ移し、今ある本体（`{ choice, userId }`）と一緒に渡す（5.15）。投票の更新の Activity（`modules/federation/poll-delivery.ts`）の組み立ても、純粋な関数に分ける。時計を読む3か所の位置と順は変えない。投票の後の3つの処理を、追跡を通す形につなぎ直す（5.5）。リモートへの投票の配送（時計を読む、`renderVote`、ジョブの投入）は、`platform/poll-vote-effects.ts` から、`modules/federation` の後処理の UseCase へ移す（5.15）。宛先の読み取り（`readOwner`）は、投票の UseCase に残す |
| note | 5 | ノートの読み取り（1件、一覧、関連、注目、作者の表示） | `renderNote` を直し、ノートの本文とリアクションの、URL が空の絵文字を、空の文字列で返す（6.8）。ノートを返すすべての応答と、stream、webhook で、この PR から同時に変わる。それまでは、キャッシュから読む形に替えた機能でも、落としたまま |
| note | 6 | タイムライン（公開、チャンネル、リスト、ロール） | 使う機能がすべて切り替わった、今の `readNoteAuthors`・`readUserRoleMaterials`・`createNoteReader` を消す（F36）。`populateEmojis` の、URL が空の絵文字を残すかを選ぶ引数も消し、いつも残す。`readNoteAuthors` を直接呼ぶテスト2本（`test/integration/public-status.test.ts`・`test/integration/instance-metadata.test.ts`）は、新しい関数に替える |
| note | 7 | 残った組み立てを `note-http.ts` にまとめ、`note-routes.ts` を無くす。HTTP アプリ全体の再公開をやめる | 経路の登録は、段階3〜6が、それぞれ共通ルータの一覧へ移している。再公開を使う30本のテストの import 先を替える |
| federation | 1 | Actor の登録、ユーザーのタグ、リモートの絵文字（`modules/federation` へ移し、追跡へ移す） | 連鎖がある（登録 → 件数の増加、メタデータの取得）。連鎖する部品は、同じ PR で移す |
| federation | 2 | 鍵、台帳、絵文字のキャッシュの DB 操作、配送のジョブ（組み立てのファイルを `federation-deliver` に改名する。3.1）。連合先の台帳とメタデータの取得を、1つだけ作って資源の組に載せ、配送のジョブはそれを受け取る（今は worker に2つずつできる。第3章の作業表 3.9） | note の段階1より先に行う（投稿の後の処理が、台帳と鍵を使う） |
| federation | 3 | 公開する Activity と Note の準備、AP のエラー。準備の手順（`composition/published-note.ts`・`published-activity.ts`）は、`modules/federation` の共通の手続きにし、埋め込む返信の分を含めて、材料を読み切ってから整形する（5.16。2026-12-22 決定）。読み取りどうしの順は変えない。応答とログは変わらず、整形に失敗する行があるときに、残りの材料も読むようになる。`test/unit/federation/local-featured.test.ts` は、応答の比較と、本家の実行記録を残し、整形をまたぐ順の比較だけを、読み取りがすべて整形より先に済むことの確認に替える。例外を比べているもののうち、読み取りの失敗が先になるもの（`mfm-ruby`、`invalid-tag-before-media` など）は、期待値を替え、理由を PR に書く。`http/activitypub-notes-api.ts` が足している `@context` を、`modules/federation` の関数が付ける形にする（5.15。項目の順も変えない）。リレーへの配送（`modules/federation/relay-delivery.ts`）は、後処理の UseCase として、呼び方と待ち方を残す（5.5）。署名のポート（`attachLdSignature`）は、`signature` に入れる値だけを返し、Activity に入れるのは `modules/federation` にする（5.15。`platform/jsonld-signature.ts` を含む。送る内容は変えない） | note の段階1の後。`ActivityFetchError` の ID が、応答に出ているかを確かめる |
| federation | 4 | AP の読み取り（featured、Outbox、絵文字、フォローの一覧、WebFinger）。featured と Outbox の一覧は、全件の材料を読み切ってから、1件目を整形する（5.16）。今の比較テストは、一覧の準備をテストの中で組み立てているので、実際の一覧の手順で、最後の1件の読み取りが終わるまで、1件目も整形されないことを確かめるテストを足す。Outbox の、読み取りの順、候補の選び方、並びの比較は残す。`http/activitypub-outbox-api.ts` と `http/activitypub-emoji-api.ts` が足している `@context` を、`modules/federation` の関数が付ける形にする（5.15。項目の順も変えない） | — |
| federation | 5 | ローカルの Actor と、リモートのユーザーの取得。`http/activitypub-actor-api.ts` が、公開鍵の応答に足している `@context` を、`modules/federation` の関数が付ける形にする（5.15。項目の順も変えない） | — |
| federation | 6 | 連合先の管理と読み取り | `RuntimeResources` から `instanceAdministration` を外す |

### 機能の PR に着手するときに書くこと

着手する人が、PR の説明に書く。この表には書き足さない。

- 触るファイルの一覧（その時点の `develop` で数え直す）。
- 章の作業表の、どの行の、どの分を済ませるか。
- 挙動の変更が、上の「挙動を変えると決めた箇所」のどれにあたるか。
- 待たずに起動する処理の、連鎖の有無（確かめ方は、第3章の作業表）。
- 走らせたテスト。
- 今回は直さずに残す、途中の形と、それを直す PR。
- 本家の順や、時刻の読み直しを根拠に、決まりの例外を使う箇所は、本家の固定の commit、ファイルと行、例外にあたる理由。
- 手本にしたファイル（役割ごと。通過した PR の番号を添える。role には無い）と、[規約のゲート](review-gate.md) の結果。

### 仕上げ

機能の PR がすべて済んでから行う。

| PR | すること | 課題 | 挙動の変更 |
| --- | --- | --- | --- |
| Z01 | `create-runtime.ts` に残った、共有の土台の組み立て（内部イベント、meta のキャッシュ、タイムラインのキャッシュ、配信用の発行口）を、`composition` の1ファイルにまとめる（3.10）。`create-runtime.ts` に、機能の中身が残っていないことを確かめる（3.6）。名前を文字列で受け取る `publishInternalEvent` を消し、`modules` と `composition` に、内部イベントの名前（ロールの専用の通知を含む）が残っていないことを確かめる（6.11）。この関数を直接呼ぶ結合テスト3本（`antenna-read`・`user-webhook-management`・`system-webhook-delivery`）は、それぞれの機能の PR が替える。先に出した通知の観測を待つために、テスト専用の名前を送っているものは、同じ接続から送る性質を保つ | #768 #777 | なし |
| Z02 | migration の確認の後の初期化（meta の先読み、お知らせ保管の予約の復元）を、`composition` の1つの関数にまとめ、`processes/lifecycle.ts` から呼ぶ（3.27） | #768 | なし |
| Z03 | 登録が空になった、HTTP の待ち合わせの仕組み（`composition/http-app-work.ts`、`http-app.ts` の登録の口、`processes/http.ts` の呼び出し、`test/unit/composition/http-app-work.test.ts`）を消す。`drainHttpAppWork` を呼ぶテストが残っていれば、呼び出しを消す | #771 #775 #776 | なし |
| Z04 | Inversify をやめる。文書を直す（第3章の作業表の 3.8 の行） | #769 | なし |
| Z05 | 共通ルータを呼ぶ場所の検査を足す（`codeShape.router`）。使われなくなった `limitGuest` の項目と、`authorizeFacts`（F44）を消す。共通ルータの、消費の部品の引数を必須にする（F45） | #770 #772 | なし |
| Z06 | エラーの ID の直書きと、`'RATE_LIMIT_EXCEEDED'` の直書きの検査を足す（`codeShape.errorIds`・`codeShape.rateLimit`） | #771 #775 | なし |
| Z07 | `composition` と `http` の、ファイルの名前の検査を足す | #768 #771 | なし |
| Z08 | 例外の一覧が空であることを確かめ、一覧と、それを読み込む処理を消す | #773 #774 #776 #777 #778 | なし |
| Z09 | 「終わりの条件」を照らす。14の課題の完了条件、章の作業表に残った行、[検査に足す決まりと、消す例外](checks.md) の済みの印、章に出てくる仕組みの実名。検査に載らない条件（トランザクションの外で、サーバーの設定とロールの材料を DB から直接読む箇所が無いこと（3.23。9.8 の表の除外を除く）、`isModerator: false` などの固定が、`modules/role` の関数の外に無いこと、5.5 と 6.13 が認めたものを除き、実行中の処理を覚える `Set` が無いこと（残したものは、認めた根拠と、完了を待つ箇所を確かめる）、#771 の全体の条件など）は、ここで数え直して確かめる。済んだら、規約の README の冒頭の注と、`worktable/` を消す。規約のゲートも終える。`.codex/agents/layer_rules_reviewer.toml` と、`packages/backend-next/AGENTS.md` のゲートへの案内を消し、規約 9.8 の表の項目を、`docs/review/` に写す | — | なし |

- [後で判断すること](deferred.md) の項目は、この一覧に載せない。判断の時期は、それぞれの項目に書いてある。Z09 の前に、すべての項目が消えていること。
- 検査を足す時期は、章の作業表の「検査の時期」と [検査に足す決まりと、消す例外](checks.md) のとおり。Z05、Z06、Z07 のうち `composition/*-http.ts` と `http/*-api.ts` の名前の検査は、Z01〜Z04 を待たない。機能の PR がすべて済んだら、すぐに足す。Z07 のうち、`composition` の HTTP 以外のファイルの名前の検査は、#768 が終わる Z01・Z02 の後に足す。
- テストの待ち方を、追跡を待つ形に替えるのは、待ち合わせの登録を消す機能の PR（上の「機能」）。Z03 は、空になった仕組みを消すだけ。

### 着手の前に決めること

PR の一覧を作る中で見つかった、まだ決まっていないことと、[規約のゲート](review-gate.md) が「規約に無い判断」として返したことを、ここに書く。その PR に着手する（止まった PR は、再開する）前に、方針を決めて、規約か作業表に書き、行を消す。

2026-12-22 に、「あるべき姿に寄せる」を基本の方針と決めた。それより前に決めたことを、この方針で見直している。次の表は、見直しで見つかり、まだ決めていないもの。上から順に、1つずつ決める。決めるまで、関わる PR に着手しない。

| 決めること | 関わる PR | 今わかっていること |
| --- | --- | --- |
| 整形を呼ぶのを `modules` だけにするか（3.17、5.4、5.15、5.16、6.5、6.8） | F36、F60、整形済みの値を返すポートを持つ機能 | 今の決まりは、`platform` が整形の関数を呼ぶことを認めている。どちらで整形するかの基準は無い。F60 は、材料の形が決まるまで、`load` と `renderPage` の形を直す部分に着手しない |
| ノートをまとめて読む上限を揃えるか（C-5） | note の段階1より前。ノートの一覧を持つ機能 | 書き方は4通り、成否は2通り。全体で1つの上限を持つ3か所だけが、参照の多い、正しいページを 500 にする |
| トランザクションの中で待つ監査の5種を、待たずに書く形に揃えるか（5.14） | F40、role、page | 本家は待たない。今の形は、2026-10-16 に、本家との違いとして承認した |
| 並べて始めた処理の一部が失敗したときの待ち方と、worker の処理器だけの待ち合わせ（5.5、6.12〜6.14、C-9） | F28、F29、F39、並べて処理を始める機能 | 全件の完了を待ってから失敗を返す関数（`platform/settle-all.ts`）は、既にある |
| キュー管理の接続を資源にするか。定期ジョブの登録の位置（3.3、3.6、3.25、3.26、C-3） | F29、F49、F50、queue | — |
| ジョブの処理の形（入力の渡し方、検証、進捗、時計、待ち合わせの返し方）と、期限の切れたミュートを消すジョブの置き場（5.3、6.15、3.1） | F39、ジョブを持つ機能 | ジョブの組み立ての名前は、モジュール名で始めると決めた（3.1）。`expired-mutings` の行き先だけが決まっていない |
| 2段のキャッシュの共通の部品（C-6）と、タイムラインの名前の作り方（6.11） | F58、F61、キャッシュを持つ機能 | 通知を受ける2つ（チャンネルの関係、アンテナが使うフォローの一覧）は、購読が切れている間、メモリも Redis の値も読まない（6.17）。アバターの飾りとアンテナの一覧は、今は、読み取りの途中で通知を受けても、読んだ値をメモリに入れる。サーバーの設定（6.17）と同じ形に揃えるかも、ここで決める |
| 接続のメソッドの検査の方法（3.19）、環境変数を読む場所、診断用のエラーの使い分け（5.13）、GET の型変換の置き場（4.4）、動かさない9ファイルの範囲（10.1）と 8.3 の対象、`composition`・`platform/database` のディレクトリの分け方、認可のテストで使う偽物（H-5）、検査を入れる時期、`drive/files/update` が更新の後にモデレーターかを読み直すこと（C-1、5.9） | F07、F10、F27、F42、F55 など | 小さいものをまとめた行。決めるときは、1つずつ分ける |
