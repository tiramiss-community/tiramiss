# 作業表（検査に足す決まりと、消す例外）

検査（第9章）は、2回に分けて入れる（#778。2026-12-15 決定）。

- 今のコードで守れる決まりは、土台の F07〜F09 で入れた。既存の違反は、例外の一覧に登録する。ただし、`http` と `platform` の間の18行、`config` から上の層への7行、`modules/user-list/public.ts` の `Date.now()` の1件は、F07 の前に F02〜F06 で直したので、例外に載せていない。
- 仕組みができるまで守れない決まりは、その仕組みを作る PR が済んだときに足す。残っている違反は、例外の一覧に登録する。

この表は、後から行う作業（検査に足す決まりと、例外の一覧から消す行）を、受け持つ課題ごとに並べる。各課題は、実装が終わるときに、自分の行を済みにする。行は消さずに、済みの印を付ける。検査をまとめて実装する場所ではない。

- 複数の課題が受け持つ行は、課題ごとに、済んだ分をその行に書く。検査を足すのは、その行に書いた PR（F74 など）。PR を書いていない行は、要る実装を最後に終えた課題が足す。先に終えた課題は、自分の分を済ませ、残る作業と課題を書けば、自分の完了条件を満たす。

- なぜ分けて書くか: 足す時期が課題ごとに違う。#778 の作業としてだけ書くと、各課題の実装のときに見落とす。
- 例外の一覧は、`packages/backend-next/layer-rules/exceptions.json`（F07 が作った）。
- 例外の一覧を使うのは、リファクタの間だけ（終わった後の決まりは 9.5）。
- 例外の一覧は、検査を入れた時点で、すでにあった違反を登録したもの。登録した違反は、検査を通る。検査を入れる PR が登録するときのほかは、行を足さない。一覧は、減る一方にする。
- 例外の行は、その違反を消した課題が、同じ PR で消す。
- ファイルを移す・改名するときは、一覧の行も同じ PR で直す。分ける・まとめるときは、行を付け替えてよい。条件は、違反の合計（import の行数、件数で持つ例外の件数）を増やさないこと。
- 件数で持つ例外（接続の項目、Entity の値の流れ、行のキャスト、エラーの ID、共通ルータを呼ぶ場所、`RATE_LIMIT_EXCEEDED`）は、件数が増えたときも、減ったのに一覧を直していないときも、検査が失敗する。
- 違反が無くなったのに例外の一覧に残っている行は、unit のテストが失敗して知らせる。
- 例外の一覧が空になったら、一覧を読む仕組みごと無くす。
- 各検査が走り始める時期と、層ごとの既存の違反の扱いは、章ごとの作業表の「検査の時期」にある。

パスは、特に書かない限り `packages/backend-next/src/` からの相対。`test/` で始まるパスは `packages/backend-next/` からの相対。数は `develop` の `428651dfa0` のもの。

## 1. 検査に足す決まり

今は入れられないもの。

- [ ] #775: `modules` に、エラーの ID（UUID の形の文字列）を書かない。今は170個・42ファイル。F74 で、今の違反を例外に登録して足す。
- [ ] #771・#775: `composition` に、エラーの ID を書かない。今は34個・19ファイル。このうちレート制限のエラーの ID（`composition` に14か所: `*-http.ts` の12ファイルと、`user-mute.ts` の2か所。ほかに `http` の4ファイル）は、#775 の作業で消える。F74 で、今の違反を例外に登録して足す。
- [ ] #770: 共通ルータ（`createApiEndpoints`）を呼ぶのは、`composition/http-app.ts` だけ。今は、ほかに66ファイル（`3aeba0cad0`。`composition` 55、`http` 11）。F74 で、今の違反を例外に登録して足す。
- [ ] #775: `'RATE_LIMIT_EXCEEDED'` を書くのは、`http/api-error.ts` だけ。今は、ほかに23ファイル・30件。F74 で、今の違反を例外に登録して足す。
- [x] #773: 葉のモジュールの一覧に、`pagination` を足す（`modules/shared` を置き換えたとき）。F30 が、検査（`leafModules`）と一緒に足した。
- [x] #774: 葉のモジュールの一覧に、`audit` を足す（記録の型だけにしたとき）。F33 が足した。
- [x] #776: 葉のモジュールの一覧に、ノートの言葉のモジュール `note-terms` を足す。F32 が足した。
- [ ] #776: 葉のモジュールの一覧に、`hashtag` を足す（一覧の操作を `hashtag-catalog` へ分けたとき。hashtag の PR）。
- [ ] #772: `modules` の、`access.authorize` が返した Promise を待たない呼び出し（文として置いただけのもの、`void` を付けたものを含む）を、型検査器を使うテストで見つける（5.6）。窓口を作る F42 で足す。
- [x] #779: `test` の `.ts` と `.mjs` に書かれた、backend-next の `built/….js` のパスに対応する `src/….ts` が実在することを、unit テストで確かめる（10.5）。F27 で足した。
- [x] #779: `built` を使うテストの開始の前に、`built` の古さを確かめる（8.8）。動かさない3ファイルが今のパスにあること（10.1）と、現行の説明に書いた `src`・`test` のパスが実在すること（10.3）を、unit テストで確かめる。F27 で足した。
- [ ] #768: 差し替えの引数のすべてのキーが、組み立ての結果に反映されることを、unit テストで確かめる（3.15）。F56 で足す。
- [ ] #768: `process.env` を読むのは、`config/load-config.ts`・`platform/logger.ts`・`platform/process-errors.ts` だけ（7.6）。F71 で足す。例外なしで入る。
- [x] #779: `test` の決まりを足す（unit テストは自分のモジュールの内部まで、ほかは `public.ts` だけ）。F24 が足した。先に直せる19件は、F23 で直した。残りの7件は、例外の一覧に載せた（下の 2.）。
- [x] #779: `test` で、`vi.mock` に `src` のパスを文字列で書く形を禁じる。F26 が足した。20か所は、F25 で `vi.mock(import('…'), …)` に書き換えた。
- [x] #779: 上の禁止を、`vi.unmock`・`vi.doMock`・`vi.doUnmock` にも広げる。F76 が、例外なしで足した。
- [ ] #771・#768: `composition` のファイル名と、`http/*-api.ts` のファイル名が、`modules` のディレクトリ名で始まる。F74 で、改名か移動を待つファイルを例外に登録して足す。対象にしないファイルは、検査から外す一覧に書く。仕分けは、第3章の作業表の「名前の仕分け」と、第4章の作業表の 4.1。

## 2. 例外の一覧から消すもの

既存の違反。

- [ ] #768: `platform` から `composition` への import（19行。`platform/connect-resources.ts`）。同じファイルの Entity の import。`composition` と `platform` にまたがる循環。
- [ ] #769: `inversify` の import（`composition/create-runtime.ts`）。
- [ ] #771・#768・#772: `composition` の Entity・`typeorm` の import（27ファイル。Entity 16、`typeorm` 17、両方6）。
  - #768 が受け持つ5ファイル（`favorite-achievements.ts`・`instance-admin.ts`・`posting-notifications.ts`・`posting-search.ts`・`user-mute.ts`）の分は、#768 が消す。
  - 認可の材料の読み取り（`readActor` の手書き）のための `MiUser` の import（`antenna-management-http.ts`・`antenna-read-http.ts`・`clip-management-http.ts`・`user-lists-http.ts`）は、#772 が消す。
  - `chat-rooms-http.ts` の `MiUser` の import は、下の `readMoved` の行のとおり。
  - 残りは、型だけの import も含めて、#771 が消す。
- [ ] #771・#768・#772: `composition` の接続の項目の参照（`3aeba0cad0` で67件・21ファイル。DB 53件・17ファイル、Redis 14件・7ファイル）。処理を `platform` へ移したときに、そのファイルを扱う課題が消す。
  - DB のうち、上の認可の材料の読み取りの4ファイル・10件は、#772 が消す。`favorite-achievements.ts`・`instance-admin.ts`・`posting-search.ts` の8件は、#768 が消す。`chat-rooms-http.ts` の2件は、下の `readMoved` の行のとおり。残りの9ファイル・33件は、#771 が消す。
  - Redis の14件は、すべて #771 が消す。
- [ ] #772: `composition/chat-rooms-http.ts` の `readMoved` が使う `MiUser` の import と、`getRepository`・`findOneByOrFail` の参照。呼び出し元を読む共通の関数（6.6）ができた後、chat の PR が `readMoved` を無くし、例外から消す（第5章の作業表 5.9）。#771 は、この3件を受け持たない。上の2行の数に含まれる。同じファイルの Redis の4件は、#771 が消す。
- [ ] #771・#768: `composition` の `ioredis` の import（4ファイル。`default-role-policies.ts`・`federation-keys.ts`・`posting-notifications.ts`・`user-mute.ts`）。そのファイルを扱う課題が消す。
- [ ] #773: `public.ts` を通らない import（F07 の時点で188行。うち `modules/shared` への60行は、F30 が消した。`audit/read.ts` への2行は、F33 が消した。うち3行は下の #774 の分で、#774 が終わるまで残る）、自分の `public.ts` の import（32行）、`*-public.ts`（3ファイル）、`public.ts` の無いモジュール（3つ）、名前を並べるだけになっていない `public.ts`（46ファイル）、`note-draft` の循環。
- [ ] #773: テストの例外6件（`public.ts` にまだ載っていない名前を使うテスト。`drive` の型3つを4か所、`user-mute` の `createUserMuteList` を1か所、`channel` の `isChannelRelated` を1か所）。名前を `public.ts` に載せたときに、テストを直して消す。
- [x] #774: ファイル単位の循環（`federation`・`note`・`platform/job-queue` の3つ）。F31 が消した。
- [ ] #774: モジュール単位の循環（`note`・`federation`・`drive` の3つ）、`drive` から `note` への import（2行）、`drive/attached-notes.ts` への直接の import（3行）。F75 が消す。循環の `audit`・`role`・`user-detail` の分と、`audit/read.ts` への2行は、F33 が消した。
- [x] #774: テストの例外1件（`test/integration/moderation-logs-read.test.ts`）。F33 が、監査の一覧を `modules/moderation-logs` へ移したときに消した。
- [ ] #777: Entity の値が業務コードへ渡る箇所（F09 の時点で141件・68ファイル。このうち `platform/search-index.ts` の1件は、`posting-search.ts` の読み取りを `platform/database` へ移す note の段階1（#768）が消す）、`platform` の直下の Entity・`typeorm` の import（5ファイル）。
- [ ] F66: `RETURNING *` の行の、キャストと展開（7件・5ファイル。`raw` の値をキャストする形が6件、キャストを書かずに展開して返す形が1件）。
- [ ] #770・#771・#775・#768: F74 が登録する行。共通ルータを呼ぶ場所（66ファイル）、エラーの ID（`modules` と `composition` の61ファイル・204件）、`RATE_LIMIT_EXCEEDED`（23ファイル・30件）、ファイルの名前（`composition` 49本、`http` 17本）。数は `3aeba0cad0` のもの。登録する行は、F74 の時点で数え直す。それぞれ、そのファイルを扱う機能の PR が消す。`composition/http-app-work.ts` は Z03 が消す。
