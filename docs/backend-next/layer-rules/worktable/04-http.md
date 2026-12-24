# 作業表（第4章 `http` の分）

前提と、行を消す条件は、第3章の作業表と同じ。パスは、特に書かない限り `packages/backend-next/src/` からの相対。数は `develop` の `428651dfa0` のもの。

## 決まりごとの、今の状態と直す課題

### 定義のファイル

| 決まり | まだ無いもの | 今の状態 | 課題 |
| --- | --- | --- | --- |
| 4.1 | — | `3aeba0cad0` で、`http/*-api.ts` 53本のうち、19本の名前が合っていない。検査から外すのは2本（`browser-control-api.ts`・`static-assets-api.ts`。どのモジュールにも属さない）。改名するのは17本（`.ts` は省く）。`federation`: `activitypub-actor-api`・`activitypub-emoji-api`・`activitypub-follow-collections-api`・`activitypub-notes-api`・`activitypub-outbox-api`・`webfinger-api`・`well-known-api`。`note`: `featured-notes-api`・`list-role-timelines-api`・`notes-list-api`・`poll-vote-api`・`public-timelines-api`・`related-notes-api`。`announcement`: `announcements-api`。`avatar-decoration`: `avatar-decorations-api`。`emoji`: `public-emojis-api`。`page`: `pages-api`。ほかに、名前は検査を通るが、中身が別のモジュールのものが3本ある（例外の一覧には載らない）。`note`: `channel-timeline-api`。`search`: `note-search-api`。`chart`: `note-charts-api` | 改名は、そのファイルを扱う機能の PR（#771。テストは import 先だけを変える）。#771 が新しく作る約40本も、同じ決まりで名付ける。全体の進め方の F75 が `drive/attached-notes.ts` を `note` へ移すと、`drive-attached-notes-api.ts` の所属も変わる（改名は drive の段階2。第3章の作業表 3.1） |
| 4.2 | — | 配列を返すファイルが21、単一の定義を返すファイルが2（`poll-vote-api.ts`・`drive-attached-notes-api.ts`）、自分で共通ルータを呼ぶファイルが8（`public-emojis-api.ts` は21と8の両方に入る）。認証器と logger を引数で受け取るファイルがある（`Omit<ApiEndpointsOptions, 'endpoints'>` の形）。引数の形も揃っていない。`ReturnType<typeof …>` を使うファイルは30。そのうち、UseCase を生成関数の戻り値の型でそのまま受け取るのは27（残りは、`Pick` で操作を絞る `note-charts-api.ts` と、UseCase ではない型に使う `nodeinfo-api.ts`・`static-assets-api.ts`）。使う操作を並べた型を手書きするファイルが7（`role-api.ts` を含む）。定義を `composition` に直書きしたファイルが40ある | 配列に揃えるのは #770。引数の形を揃えるのも #770（手書きの7ファイルと、`Pick` で絞る `note-charts-api.ts` を直す）。`flash-http.ts` が `flash-lists` を `.route` で取り込む箇所は、配列の結合に替える（#770）。`composition` の直書きを `http` へ移すのは #771 |

### 定義に書く項目

| 決まり | まだ無いもの | 今の状態 | 課題 |
| --- | --- | --- | --- |
| 4.3 | 認可要件の「移行済み」と「ロールポリシー」の項目。charset の項目 | `AccessRequirement`（`modules/access/authorize.ts:9-15`）の項目は、資格、`secure`、モデレーター、管理者、`kind` の5つ。移行済みは20ファイルが、ロールポリシーは4機能が、UseCase の中で手書きしている。`emoji`・`emojis` は、共通ルータを自分で呼び、その外側の Hono のミドルウェアで charset を付けている（`public-emojis-api.ts:24-34`） | 認可要件の項目は #772。charset を定義の項目へ移すのは #770（その定義の成功の応答とエラーの応答に付け、項目を書かない定義の応答は変えない） |
| 4.4 | 共通ルータが渡す基準時刻 | `handle` の形は `(access, input)`。`http` と `composition` を合わせて、37ファイルの定義53個が、`handle` の中で `Date.now()` を56回読む（`http` 15ファイル・20個、`composition` 22ファイル・33個。時計の関数を渡す箇所は別）。定義の側で入力を検証するのが13ファイル（`http` 9、`composition` 4。どれも資格不要。`composition/test-controls-http.ts` の `reset-db` だけは書き込みで、検証の後に、対象の確認、Redis と DB の初期化を行う。検証を呼ぶ位置を移すときに、この順を保つ）。ユーザーの ID を取り出して渡すのが11エンドポイント（共通ルータの定義5個・9エンドポイントと、`notes/show`・`notes`）。ほかに `users/search`（資格を渡す）と `get-avatar-decorations`（真偽値を渡す）がある。整形の関数は `http/role-response.ts` にあり、呼ぶのは `http/role-api.ts` と、管理画面のユーザー情報を返す `composition/admin-users-http.ts` | すべて #775。ユーザーの ID を渡している11エンドポイントは、`AccessRequest` を渡す形に揃える。「ログインしていれば使う」読み取りは、UseCase の中で `access.credential?.userId ?? null` を読む。Role の整形の関数は `modules/role` へ移す（書き換えは、`src` が `http/role-api.ts`・`http/role-response.ts`・`composition/admin-users-http.ts` の3ファイルと Role の UseCase、テストが約7ファイル）。`notes/delete`・`notes/unrenote` の専用の検証器は、#770 が共通ルータへ移すときに `compileInput` へ寄せる。`notes/create` の専用の検証器も寄せる（2026-12-22 決定。Ajv の設定、ID の形式、失敗のときの応答の値は、`compileInput` と同じ。応答の JSON の項目の並びだけは変わりうる）。あわせて、`NoteCreateErrorCode`・`NoteDeleteErrorCode` と、`http` の2つの表から、`INVALID_PARAM` を消す。基準時刻を読む位置が、材料を読んだ後からリクエストの冒頭へ移る箇所がある（Role など。差はミリ秒の単位）。設計書 `docs/superpowers/specs/2026-10-17-role-evaluation-design.md` の 4.1 の「最初の評価時に確定する」を、「リクエストの冒頭で読む」に直す（#775） |

### エラーの表

| 決まり | まだ無いもの | 今の状態 | 課題 |
| --- | --- | --- | --- |
| 4.5 | エラーの表を引く、`http` の共通の関数 | `modules` のエラークラス68個のうち、31個が code・ID・文言を持つ。`modules` にあるエラーの ID は170個・42ファイル。変換の表は、`http` の24ファイルと `composition` の30ファイルにある。`instanceof` を見て表を引く形の手書きが約55か所 | エラーを理由だけにし、表を `http` へ移すのは #775。`composition` の表は、#771 が定義と一緒に移す。表を引く関数は、#775 が表を書き直すときに作る（#776 の決定） |
| 4.6 | 共通のエラー `RateLimitExceeded`（`modules/access/errors.ts`）と、共通の表のその行。共通の表の「移行済み」と「ロールポリシー」の行。文字列の入力の変換の失敗のエラー（`modules/access/errors.ts`）と、共通の表のその行 | `'RATE_LIMIT_EXCEEDED'` を書くファイルが、`api-error.ts` のほかに23。レート制限の超過の投げ方は5通り。移行済みの共通の ID（`56f20ec9…`）は22ファイル、ロールポリシーの拒否の共通の ID（`7f86f06f…`）は5ファイルに書かれている（code の文字列を含むファイルは、`YOUR_ACCOUNT_MOVED` が38、`ROLE_PERMISSION_DENIED` が9）。変換の失敗の ID（`0b5f1631…`）は、`http/api-endpoint.ts` と `http/note-charts-api.ts` に書かれている | レート制限は #775。移行済みとロールポリシーは #772（ID と文言が今と変わらないことを、機能ごとに確かめる）。`notes/delete` に固有の `ACCESS_DENIED`（他人のノート。ID は共通の拒否と別）は、定義の表に残す（#770）。変換の失敗は F73（`note-charts-api.ts` の分は、charts の5本を共通ルータへ移すときに消す） |
| 4.7 | 定義の `limit`。それに従って消費する、共通の部品 | 本家の `meta.limit` を持つエンドポイントのうち、移植済みは25。値は、`composition` の15ファイルと `platform` の2ファイル（`note-rate-limit.ts`・`note-delete-rate-limit.ts`）に書かれている。資格のある呼び出しは、各 UseCase が自分のポートで消費する。資格の無い呼び出しは、16のエンドポイントだけが、定義の `limitGuest` で消費する（IP で制限する手書きが11ファイル） | #772。型と、窓口の中の消費は F42、共通ルータの側は F45、共有の部品は F56。値を定義へ移し、UseCase の制限のポート、`limitGuest`、手書きの消費を消すのは、機能の PR。`limitGuest` の項目を消すのは Z05。資格の無い呼び出しの制限が、本家と同じ範囲に広がる（全体の進め方の「挙動を変えると決めた箇所」） |

### 共通ルータ

| 決まり | まだ無いもの | 今の状態 | 課題 |
| --- | --- | --- | --- |
| 4.8 | — | 共通ルータを通らないエンドポイントが10ある（`notes/create`・`notes/delete`・`notes/unrenote`・`notes/show`・`notes` と、charts の5本）。認証とエラーの変換を、ハンドラごとに持つ。`/api/v1/instance/peers` の定義は `composition/instance-read-http.ts` にある | 10本を共通ルータへ移すのは #770。読み取りの7本（`notes/show`・`notes`・charts の5本）は、入力の検証（`notes/show` と `notes` は、閲覧者の ID の取り出しも）を、`http` から UseCase の中へ移し、`(access, input, now)` の形にしてから移す（4.4、5.3、5.11。`notes/show` と `notes` は note の段階5、charts の5本は chart の PR）。charts の5本は、系列ごとに名前を付けた操作を `modules/chart` に作り、ポートで受け取るのは、`ChartRow[]` を返す `NoteChartStore` の `read`。今の `createNoteCharts` の `read` が行っている、期間の計算と補間、応答の組み立ては、`modules/chart` の純粋な関数に分ける（5.4、5.15）。ユーザーごとのチャートの対象は、入力の `userId` から取る。応答と、GET のキャッシュの指定（`cacheSec`）は変えない。charts の5本が手書きしている GET の型変換（`http/note-charts-api.ts`）は、そのときに消す（5.11。変換は検証器が行う）。書き込みの3本は、UseCase を `AccessRequest` を受け取る形に書き換え、呼び出し元を読む共通の関数（6.6）を窓口に渡し、`NoteCreateActor` とそれへの変換を無くしてから移す（note の段階3）。`instance-read-http.ts` は、エンドポイントの配列と `peers` の経路に分け、`peers` は `http` の独立したファイルへ移す（#770） |
| 4.9 | 基準時刻を渡す処理。charset を付ける処理。失敗のログに項目を足す口。`limit` に従う消費と、認可が終わっているかの条件 | 共通ルータ（`api-endpoint.ts:40-115`）は時刻を渡さない。呼び出し元が要るかの条件に、ロールポリシーが入っていない（`users/search` は、UseCase が 401 で拒否している）。`notes/create` は、保存の後の失敗のログを自分で書く | 基準時刻は #775。charset と、ログに項目を足す口は #770。制限と、認可の条件は #772（F42、F45） |
| 4.10 | 名前の重複を起動時にエラーにする処理 | 無い。機能ごとに Hono を作って登録するので、重複しても先に登録したほうが応答する | #770 |

### エンドポイントでない経路、機能に属さないファイル、層

| 決まり | まだ無いもの | 今の状態 | 課題 |
| --- | --- | --- | --- |
| 4.12 | クエリ文字列を解釈する共通の関数 | クエリ文字列の解釈が、`http` の4か所に手書きされている | #776 |
| 4.13 | `application` に置いた logger の型 | `http` から `platform` への import が17行ある。15行は `Logger` の型、2行は `static-assets-api.ts` が `platform/static-assets.ts` から読む値と型（`ViteHeadersTimeout` と、読み取りの型）。`platform` から `http` への import が1行ある（`platform/images/emoji-image-assets.ts` が読む型）。`modules` を `public.ts` を通さずに import するのは14行 | 層の向きは、#778 が最初の検査を入れる前に直す（`Logger` を `application` へ移す。残りは、使う側で型を宣言するか、`application` へ移す）。`public.ts` を通す形にするのは、14行のうち13行が #773。`drive-attached-notes-api.ts` の1行は、#774 が循環を解いてから直す |
| 4.14 | — | 違反は0件 | —（検査は #778。例外なしで入る） |

基準形の Role（`http/role-api.ts`）も、4.2（操作の型を手書きしている）と 4.4（`handle` の中で `Date.now` を渡す・整形する）をまだ満たしていない。

## 直すときに守ること

決まっている、作業の制約。第3章の作業表に書いたものは、繰り返さない。

- 応答を変えない。エラーを表へ移すときは、エラーの本文を調べる既存のテストと互換資料で確かめる（`src` にある ID 243個のうち228個が、どちらかに現れる）。
- 共通ルータへ移す10パス（読み取りの7パスと、書き込みの3パス）で変わるのは、想定外の例外の扱いだけ。認証より後の例外は、500 の本文が本家と同じ `info.e` 付きの形になり、ログのイベント名が `api.failed` になる。認証の途中の例外は、本文は内部の情報なしのままで、ログのイベント名が、各経路の名前（`note-show.failed`・`note-create.failed`・`note-delete.failed` など）から `api.authentication-failed` になる。正常時と 4xx の応答は変えない（全体の進め方の「挙動を変えると決めた箇所」）。書き込みの3パスは、今は 500 の本文に `info` が無く、ログのイベント名は `note-create.failed` と `note-delete.failed`（`notes/unrenote` も `note-delete.failed`）。今の各経路は、認証も同じ `try` の中で扱っている。採らなかった案: 書き込みの3パスだけ、今の本文とログの名前を保つ（共通ルータに、定義ごとに 500 の形を変える口が要る）。
- 書き込みの3パスは、認可要件を空にした定義を一時的に置く形で移さない。
- 判定の順（資格 → レート制限 → 凍結 → 移行済み → 権限 → 入力の検証）を変えない。共通ルータの中の順（内部のクライアントの要件 → 資格の無い呼び出しの制限 → 資格の拒否）と、認証の途中の想定外の例外の扱い（`api.authentication-failed`、内部の情報を付けない 500）も変えない。
- `notes/create` が、保存の後の失敗で、保存済みのノートの ID をログに残す挙動を保つ。
- 認可要件の無いエンドポイントを、権限の限られたトークンで呼べることは、`test/integration/note-show.test.ts` だけが確かめている。移すときに削らない。
- `note-show.failed` は互換資料に書かれている。互換資料は過去の記録なので、書き換えない。
- 本家に合わせて時刻を読み直している箇所（`user-mute`・`channel-mute`・`poll-vote`・`bubble-game`、`create-note.ts`）は、基準時刻に揃えずに残し、理由をコメントに書く。
- `users/lists/list` の業務上の `INVALID_PARAM` は、今のままにする。

直すときに一緒に変わる共有のテスト（#770）:

- `../test/unit/note/create-api.test.ts`、`../test/unit/chart/api.test.ts`。
- UseCase を直接呼ぶ5ファイル（`../test/unit/note/` の `create-note`・`delete-note`・`unrenote`、`../test/integration/note-application`、`../test/unit/federation/remote-user`）。
- ログのイベント名を見る `../test/integration/` の `note-create-relations`・`note-hashtags`。
- 機能ごとの Hono を直接作るテスト（Role など）は、配列を共通ルータに渡す形へ書き換える。

## 検査の時期

| キー | 走り始める時期 | `http` の既存の違反の扱い |
| --- | --- | --- |
| `layers.allow`（`http` と `platform`） | #785 の直後 | 違反（`http` → `platform` 17行、`platform` → `http` 1行）を、#778 が検査を入れる前に直す。例外には載せない |
| `entity`、`bannedPackages` | #785 の直後 | 違反は0件。例外なしで入る |
| `publicEntry` | #785 の直後 | 今の14行を例外の一覧に登録する。13行は #773 が消す。`drive-attached-notes-api.ts` の1行は、#774 が循環を解いてから消す |
| ファイルの名前（`http/*-api.ts`） | F74 | 改名を待つ17本を、例外の一覧に登録する。消すのは、各機能の PR。外す2本は、検査から外す一覧に書く |
| `cycles`（ファイル単位） | #785 の直後 | #774 が挙げた今の循環に、`http` のファイルは入っていない |
| `codeShape.router` | F74 | 今の違反（11ファイル）を例外の一覧に登録する。消すのは、各機能の PR |
| `codeShape.errorIds` | F74 | `http` は調べない。調べるのは `modules` と `composition` |
| `codeShape.rateLimit` | F74 | 今の違反（6ファイル・6件）を例外の一覧に登録する。消すのは、各機能の PR |
| `codeShape.env` | F71 | 例外なしで入る。今の違反は、F70 と F71 が消す |

## 別の章に書くこと

第4章を書く中で出てきた、ほかの章の決まり。

- 第5章「認可」:
  - 判定の順（資格 → レート制限 → 凍結 → 移行済み → モデレーター・管理者 → ロールポリシー → scope → 入力の検証）。レート制限の消費から scope までを、`access.authorize` の中で行う。
  - 呼び出し元が要らず、`limit` が無いか資格の無い呼び出しは、認証結果を作る時点で認可が終わる。それ以外では、UseCase が `access.authorize` を呼ぶ。
  - ロールポリシーの判定で、管理者と root を免除する扱い。
- 第5章「UseCase の形」: UseCase は操作ごとに分けて公開し、引数は `(access, input, now)` の順にする。使わないものは省く。
- 第5章「入力・時刻・エラー・監査」:
  - エラーは理由だけを投げる。目印だけのクラスは、そのまま使う。`RateLimitExceeded` は `modules/access/errors.ts` に置く。
  - 入力のスキーマの断片（ID の形式、空の入力、ID を1つだけ受ける入力、ページングの項目）は `modules/access` に置く。検証器の生成も1つにする。
- 第5章「整形とページング」: UseCase は、応答の形に整えた値を返す。
- 第8章: 機能ごとの Hono を作らず、定義の配列を共通ルータに渡してテストする。

## 未決のこと（第4章に関わるもの）

記号は、第3章の作業表（A〜D）と重ならないよう、E から始める。

- **E-1**: （済み）定義のファイルの公開関数は、UseCase を生成関数の戻り値の型でそのまま受け取る（4.2）。#770 に書いた（2026-12-17）。
- **E-2**: （済み）エンドポイントでない経路（4.11）の中の書き方には、決まりを設けない。応答の形は、経路ごとに本家に合わせる。4.11 と #770 に書いた（2026-12-17）。2026-12-22 に、業務の結果を表す応答の本文は `modules` が完成形で返すと決めた（5.15）。直すのは、ActivityPub の4ファイル（federation の段階3〜段階5）と、nodeinfo と、host-meta（`http/well-known-api.ts`。federation の段階4）。
- **E-3**: 実装時に決める名前。`peers` を移す先のファイル名、失敗のログに項目を足す口の形、エラーの表を引く関数の名前、charset の項目の名前。実装した課題が、章へ実名を書き足す。
- **E-4**: （済み）書き込みの3パスも、想定外の例外の扱いを読み取りの7パスと同じにする。認証の途中と後の区別も書いた。#766 と #770 に書いた（2026-12-17）。
- **C-4**: （済み）レート制限は、定義の `limit` に書く（4.7。2026-12-22 決定）。
