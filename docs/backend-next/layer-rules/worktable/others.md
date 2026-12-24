# 作業表（第2章・第7章・第8章・第9章・第10章の分）

前提と、行を消す条件は、第3章の作業表と同じ。パスは、特に書かない限り `packages/backend-next/` からの相対。数は `develop` の `428651dfa0` のもの。

## 決まりごとの、今の状態と直す課題

### 第2章（入口）

| 決まり | まだ無いもの | 今の状態 | 課題 |
| --- | --- | --- | --- |
| 2.1 | — | 入口のファイルは、設定を読み、logger を作り、開始の関数を呼ぶ。`cli.ts` は `composition` の関数を呼び、`http.ts`・`worker.ts` は、共通の子プロセスの起動（`run-child.ts`）を使う。機能の組み立て、業務の判断、DB の操作は書かれていない | — |
| 2.2 | 起動時の初期化をまとめた、`composition` の関数 | `src/processes/lifecycle.ts:31-32` が、meta の先読みと、お知らせ保管の予約の復元を、名前を挙げて呼ぶ | #768（F49） |
| 2.3 | — | `src/processes/http.ts` が、stream のサーバーと統計のほかに、キュー管理の接続も開いて閉じる | キュー管理の接続を外すのは、queue の PR（3.3） |
| 2.4 | — | 定期ジョブの登録の途中で接続を失っていたときだけ、元のエラーを、接続を失ったエラーに替えている（`connect-resources.ts:348-353`） | #768（F68 が、登録を初期化の関数へ移すときに消す） |
| 2.5、2.6 | — | 今の形で守られている | — |
| 2.7 | — | 下の層から `processes`・`entrypoints` への import は0件。`processes` から `entrypoints` への import も0件 | —（検査は #778） |

### 第7章（`application` と `config`）

| 決まり | まだ無いもの | 今の状態 | 課題 |
| --- | --- | --- | --- |
| 7.1 | `application` に置いた、logger の型と `DiagnosticError`、`settleAll` | `src/application` にあるのは、`transaction.ts` と `outbound-http.ts` の2つ。logger の型と `DiagnosticError` は `src/platform` にある | #778 の最初の作業。`Logger` の型と、それが使う `AccessLogMetadata` の型を移す。import の書き換えは、`Logger` が `src` の55ファイル（`platform` 30、`http` 15、`composition` 9、`processes` 1）と `test/helpers/business-jobs.ts` の計56ファイル、`DiagnosticError` が35ファイル（`platform` 24、`composition` 5、`config` 2、テスト4）。`DiagnosticError` は、`src/platform/diagnostic-error.ts` から `application` の同じ名前のファイルへ移す。再公開は残さない。`DiagnosticError` のエラーコードの文字列とログの形は変えない。`settleAll` は、F67 が `src/platform/settle-all.ts` から移す。なぜ先に移すか: `config` の2行は、この移動でしか消えない。先に移せば、#768 が `modules` へ移す3ファイルも、#775 を待たずに移せる |
| 7.2 | — | `config` から `platform` への import が5行（`DiagnosticError` が2行、ID の方式の一覧、プライベートアドレスの解析）。`config` から `modules` への import が2行（`SearchScope` の型） | #778 の最初の作業。ID の方式の一覧（`idMethods`・`IdMethod`）、アドレスの解析（`parseAllowedPrivateNetworks`）、`modules/search` の型 `SearchScope` は、`application` へ移す（2026-12-22 決定）。使う側は、そこから import する（`SearchScope` を使うのは、`modules/search` と `config` だけ）。これらの違反（`config` から上の層への7行）は、検査を入れる前に直し、例外には載せない |
| 7.3、7.4 | — | `modules` から `config` への import は0件 | — |
| 7.5 | — | `application` から、ほかの層への import は0件。`config` の分は 7.2 の行 | —（検査は #778） |
| 7.6 | 環境変数から決まる設定の値。`process.env` を読む場所の検査 | `3aeba0cad0` で、`process.env` を読む行は22（`composition` 9、`platform` 8、`http` 2、`modules`・`config`・`processes` 各1）。規約に合うのは、`config/load-config.ts`・`platform/logger.ts`・`platform/process-errors.ts` の3行。残りは19行・18ファイル。`modules` の1行は `modules/federation/remote-actor.ts:261` | F70 が17行、F71 がレート制限の2行（`platform/api-rate-limit.ts:23`・`composition/note-draft-http.ts:36`）を替える。値の分け方と守ることは、[全体の計画](00-plan.md) の「環境変数」の表の下 |

### 第8章（`test`）

| 決まり | まだ無いもの | 今の状態 | 課題 |
| --- | --- | --- | --- |
| 8.1 | — | `test/unit` の直下に、モジュールの内部を import するテストが10ファイルある。`test/unit/<名前>/` は機能ごとのディレクトリで、モジュールと一致しないものがある | 直下の10ファイルを移すのは #779（#785 の後） |
| 8.2 | — | 違反が25件（unit 17、integration 7、`test/helpers` 1）。テストだけが使う公開名が54（Issue の数。型の位置の `import('…')` も数えると55。#773 が実装のときに数え直す） | #779 が先に19件を直し（直下の10ファイルの移動で直る15件と、すでに `public.ts` に載っている名前を使っている4件）、その直後に、テストの import の検査を入れる。残りの6件は例外の一覧に登録し、#773（5件）と #774（1件。`audit/read.ts` を直接読む `test/integration/moderation-logs-read.test.ts`）が直す。#773 の5件は、`public.ts` にまだ無い名前を使うテスト（`drive` の型3つ `DriveStoredFile`・`DriveFolderRow`・`DriveUsageSelection` を4か所、`user-mute` の `createUserMuteList` を1か所）で、名前を `public.ts` に並べてから、テストを `public.ts` 経由に直す。公開名のうち、自分のモジュールの unit だけが使うもの（Issue の数で39）を `public.ts` から外すのは #773。外のテストが使うもの（同15。`createAttemptEvaluation` は #772 が消す）は残す |
| 8.3 | 起動ヘルパ（`test/helpers` の新しいファイル） | integration の157本が、接続の関数を直接呼ぶ。134本が、`beforeAll` に同じ準備を書いている | #779（#785 の後、#768 の前。約150本を切り替える）。157本の内訳は、`beforeAll` で同じ準備をする134本と、本体や `beforeEach` でも接続する23本。本数は概数で、実装のときに数え直す。切り替えないもの: 接続そのものを確かめる約7本（`resources`・`health`・`role-publish-timeout`・`meta-initialization`・`database-diagnostics`・`system-schedulers`・`database-options`）、`createRuntime` を使う4本、アダプタだけを使う15本、integration の外から接続の関数を呼ぶ5本（unit 1、replication 2、acceptance 1、fixture の `.mjs` 1）。同じ DB へ2つ目の接続を張るもの（約12本）は、ヘルパで扱う。差し替え用の引数（3.15）をヘルパが受け取る形にするのは、#768 が引数を作るとき。migration を1回で済ませる高速化（ひな形の DB を複製する方法）は、範囲に含めない（効果を測れていない） |
| 8.5 | 資源の組ごとに待てる、待機の関数 | integration で、`drainHttpAppWork` を60本が183回呼ぶ（ほかに unit の1ファイルが3回）。機能ごとの `idle` を呼ぶテストがある。`platform` の `notePostSave`・`notePostDelete`・`pollVoteEffects` の `idle` が、26ファイル・88か所（待つ先を替えるのは #776）。このほかに、`composition` の HTTP 以外の9ファイル（第3章の作業表）の `idle` が、約70か所（#768） | 待機の関数をヘルパから出すかは、#779 が実装に合わせて決める（出しておけば、#771 の待機の変更をヘルパで受けられる）。待つ先を追跡へ替えるのは、#771・#768・#776。worker の処理器の待ち合わせ（`retention` など）を直接呼ぶテストは、待ち合わせを消す機能の PR が直す（第5章の作業表「直すときに守ること」） |
| 8.6 | 差し替え用の引数 | 組み立ては、差し替えを受け取らない。組み立ての後の `vi.spyOn(resources.<機能>)` が25本 | #768（#768 より先に、`src` の側へ差し替えの口を作らない）。組み立ての後の `vi.spyOn(resources.<機能>)` は、組み立てがメソッドを値で取り込むと効かなくなる（`note-antennas.test.ts` に例がある）。#768 で組み立て方を変えるときに、25本を確かめる |
| 8.7 | — | 文字列のパスの `vi.mock` が20か所・8ファイル（`test/unit` の `composition/queue-workers.test.ts` 7、`worker-startup.test.ts` 4、`external-resources-composition.test.ts` 3、`lifecycle.test.ts` 2、`remote-emoji-resources.test.ts` 1。`test/integration` の `resources.test.ts`・`collection-source-websocket.test.ts`・`timeline-source-websocket.test.ts` が各1） | #779（#785 の後）。20か所を書き換えた後に、文字列で書く形を禁じる検査を入れる。#768・#771 で、引数で差し替えられる形にできたものは、`vi.mock` をやめる |
| 8.8 | `built` の古さを確かめる処理。`built` を消してから作るビルド | 確かめていない。ビルドは、無くなった `src` に対応する `built` のファイルを消さない。`AGENTS.md` の検証の表は「process だけビルド後」と書いている。`built` の内部のファイルを import する `.mjs` が11ある（`test/fixtures` の `role-before-publish.mjs`・`slow-worker.mjs`・`push-registration/cache-worker.mjs`・`slow-http.mjs`・`queue-runtime-failure.mjs`・`supervisor.mjs`・`log-output.mjs`・`note-instance-counts.mjs`・`queue-admin-http.mjs`・`streaming-reset.mjs` と、`test/helpers/migration-proof-child.mjs`）。import 先は、`processes` の `lifecycle`・`http`・`supervisor`、`config/load-config`、`platform` の `logger`・`connect-resources`・`streaming-server`、`platform/job-queue` の `runtime`・`business-jobs`・`ended-poll-notification`、`platform/database` の `migrate`・`check-migrations`・`migration-sources`、`composition/role-http` など | #779（`AGENTS.md` の表も、実態に合わせて直す）。11ファイルの import 先は、#768（`connect-resources`・`lifecycle`）と、#770・#771（`role-http`）で動く。動かす課題が、同じ PR で import 先を直す |
| 8.9 | 呼び出し元の値を作る関数（`testActor`） | `readActor` の偽物を、`test/unit` の49ファイルが、13種類の形で手書きしている（`3aeba0cad0`。`readActor` という名前は55ファイルにあるが、6ファイルは、ActivityPub の Actor を読む別のポート）。別の名前で同じ役割の偽物が、ほかに10ファイルほどある。`test/helpers/note-translate.ts` にも、`readActor` と `canUseTranslator` の偽物がある（`test/unit/note-translate` の2ファイルが使う） | 関数は #772（F43）。使う側は、各機能の PR が、ポートを共通の形に替えるときに、一緒に替える。上限や真偽値を1つだけ返すポートの偽物（`readLimit`・`canUseTranslator` など）も、`testActor` のポリシーの指定に替える。`test/unit/invite/invites.test.ts` は、管理者だがモデレーターではない呼び出し元で確かめているので、`testActor` の管理者に替える。`test/unit/channel/management.test.ts` の、評価を getter で見ている2本のうち、ロールを読まないことは、`role` が呼ばれた回数で確かめる。係数・制限・凍結の順は、窓口のテスト（F42）が確かめるので、channel の PR で消す。`test/unit/role/update-role.test.ts` の、条件付きのロールと、割り当ての期限の2本は、計算の関数のテストが同じ場面を確かめていることを見てから消し、無ければ移す（role の段階1） |

### 第9章（検査）

| 決まり | まだ無いもの | 今の状態 | 課題 |
| --- | --- | --- | --- |
| 9.1〜9.4 | 設定ファイル。自作の ESLint の規則。循環と、Entity の値の流れのテスト。設定ファイルの決まりの番号が、規約に実在することを確かめるテスト（9.4） | `eslint.config.js` に、依存の規則は無い | #778（#785 の直後に、今のコードで守れる決まりを入れる）。後から足す検査は、[検査に足す決まりと、消す例外](checks.md) の行に書いた PR か課題が足し、済みの印もそこに付ける。循環は、TypeScript の構文解析で `src` の import を集め、モジュールの単位とファイルの単位の輪を出す unit のテストで調べる（試作は75行ほど、1秒未満）。規則を書くときの注意（`src` の位置を設定ファイルの場所から求める、禁止するパッケージはサブパスも見る、共有設定の `punycode` の禁止を上書きしない、接続の項目は、`context.sourceCode.parserServices` の `program` から型検査器を取り、参照した項目の宣言が `typeorm` か `ioredis` のパッケージの中にあるかで判定する（`@typescript-eslint/utils` は backend-next から解決できないので使わない。`program` が無ければエラーにする。認めるのは、`DataSource` が宣言した `manager`。角括弧、`?.`、引数と代入を含む分割代入も数える。`RedisOptions` が宣言した設定の値と、Entity の列の定義に由来する項目（`backend-upstream` をビルドしていないときに、宣言元が `typeorm` に見えるもの）は数えない）、コードの形の規則には `no-restricted-syntax` を使う、エラーの ID は、文字列の全体ではなく、UUID の形を含むかで調べる（`modules/push-registration/public.ts` に、先頭に空白がある ID が1つある）、`platform` の `as unknown as` の2件（`note-antennas.ts:89`・`outbound-http/agents.ts:79`）は Entity に関わるかを実装時に確かめる、循環は輪の辺のファイルと行をすべて出す、Entity の検査は `paths` で `backend-upstream` のソースを読む、違反に規約の決まりの番号と文書のパスを出す） |
| 9.5 | リファクタの間だけ使う例外の一覧と、残った行を見つけるテスト（運用は [検査に足す決まりと、消す例外](checks.md)。9.5 は、一覧を無くした後の決まり） | 無い | #778。一覧に行を足さないことを、`docs/review/` と `.agents/skills/parallel-pr-delivery/SKILL.md` に書く。例外の一覧は、自作の規則が読むデータファイルにする。例外を持つ単位は、import は元と先の組、循環は今ある輪の辺、Entity の値の流れはファイルごとの件数、公開入口の形はモジュール名、接続の項目はファイル・項目の名前・件数の組、エラーの ID はファイルと ID の値と件数の組、共通ルータを呼ぶ場所と `RATE_LIMIT_EXCEEDED` はファイルと件数の組、ファイルの名前はファイルのパス。常設の検査に入れない項目（`isModerator: false` の固定、実行中の処理を覚える `Set`）は、受け持つ課題が、完了のときに数えて確かめる |
| 9.7 | 検査から外す一覧 | 無い | F74。中身は、第3章の作業表の「名前の仕分け」と、第4章の作業表の 4.1 |
| 9.8 | レビューで見る項目を、`docs/review/` に置く | `docs/review/` に、層の決まりの項目は無い | リファクタの間は、[規約のゲート](review-gate.md) が、9.8 の表を当てる。Z09 で、表の項目を `docs/review/` に写す |

各検査を入れる時期は、章ごとの作業表の「検査の時期」にある。

### 第10章（ファイルを動かすとき）

| 決まり | まだ無いもの | 今の状態 | 課題 |
| --- | --- | --- | --- |
| 10.1、10.3 | 3ファイルのパスと、現行の説明のパスを確かめる unit のテスト | 現行の説明からのパスの参照は、12ファイル・93か所。今は、すべて実在するパスを指している | #779（F27）。`docs/backend-next` の md を、現行の説明と過去の記録に分け、過去の記録を確認の対象から外す（10.3）。`docs/backend-next/instance-read-361-readiness.md` は、日付と基点の commit が付いた、調査と判断の記録なので、過去の記録。`notification-transaction-lifetime-335.md`・`selected-maintenance-133.md` など、日付や基点の commit が付いた記録も、中身を読んで分ける。`docs/backend-next/upstream-ledger/README.md` は、手順の説明なので、現行の説明。同じディレクトリの `verification.md` は、検証の記録なので、過去の記録。10.2 の、動かしてよいファイルのうち `src/modules/note/timeline-plan.ts` の中身を読んで実行しているのは、`docs/superpowers/compatibility/note/timeline/reference-timeline.mjs`。ファイルを動かすと、この確認用スクリプトは動かなくなる。スクリプトは書き換えない（10.2）。確認用スクリプトが読むが、動かしても、形を変えてもよいファイル（`3aeba0cad0`。`test/` で始まるもののほかは、`src/` からの相対）: `modules/note/timeline-plan.ts`、`platform/id-codec.ts`、`platform/job-queue/connection.ts`、`platform/database` の `migrate.ts`・`moderation-log.ts`・`note-deleter.ts`・`role-update-audit.ts`、`test/helpers` の `database.ts`・`public-status-source.ts`・`admin-invite-comparison.ts`。環境変数を指定したときだけスクリプトを起動するテストは `test/integration/admin-invites.test.ts`。リファクタの間は、作業表に `src/`・`test/` から始めて書いたパスも、10.3 の実在の確認の対象に入れる |
| 10.7 | 契約テストの読み先を、基準の commit に固定する処理 | 契約テスト157本の多くが、今のファイルの内容を、記録した sha256 と照合する。ファイルを動かすと落ちる | #785（ほかの課題の実装より先）。固定する範囲は、`packages/backend-next`、`pnpm-lock.yaml`、`docs/backend-next`、`docs/superpowers/specs`（2026-12-22 に、後ろの2つを足した）。基準の commit は、切り替えの PR を作る時点の `develop` にする（2026-12-20 決定。はじめは「PR が入る直前」と書いていた）。マージの前に、`develop` の、固定する範囲のファイルが変わっていたら、最新の `develop` へ付け替えて、確かめ直す。マージの後は動かさない（先へ進めると、移動前のパスを指す証拠が読めなくなる）。CI の `fetch-depth: 0` は保つ。読み取りを差し替える処理は、リポジトリのルートの `scripts/contract-baseline-fs.mjs` の1ファイルに置き、基準の commit の ID は `scripts/contract-baseline.txt` に置く。環境変数で基準を差し替える口は作らない。差し替えの処理は、`scripts/parallel-inputs.mjs` と、それを読み込まずに backend-next を読む契約テスト2本から読み込む。差し替えそのものを確かめる契約テストを1本足す（基準の内容が返る、基準に無いファイルは作業ツリーから読む、基準の commit が HEAD の履歴にある）。完了条件は、全体の進め方の「課題ごとの完了条件」。切り替えの後の証拠が、新しいファイルを照合しないことも確かめる。契約テストの本数（`428651dfa0` で157本、`3aeba0cad0` で159本）と件数は、実装のときに数え直す。開いている PR #654 は旧方式の記録を足しているので、切り替えの後は新しい決まりに合わせる。運用の文書3つ（`.agents/skills/parallel-pr-delivery/SKILL.md`、`.codex/agents/evidence_inventory.toml`、`.codex/agents/evidence_maintainer.toml`）も書き換える |
| 10.8 | — | 直近のマージの多くが、差分の記録と登録を足している | #785 の切り替えの後は、足さない |

## 直すときに守ること

- #785 の切り替えより前に、テスト、`eslint.config.js`、照合の対象のファイルを書き換えない。契約テストが落ちる。
- 契約テストと、その補助のスクリプトは、それ自体が記録の対象になっている。読み先の切り替えのために読み込みを足すファイルは、最小にする（#785）。
- テストが `resources.dataSource` でデータを入れたり確かめたりする部分は、変えない（#779）。
- 定期ジョブの登録を確かめる `test/integration/resources.test.ts` と `system-schedulers.test.ts` は、ヘルパの有無に関係なく、#768 で中身を書き換える。

## 未決のこと

記号は、ほかの章の作業表と重ならないよう、H から始める。

- **H-1**: （済み、2026-12-17）規約の文書は `docs/backend-next/layer-rules/` に置いた。作業表は、その下の `worktable/`。設定ファイルは、それを読むツール（ESLint の規則とテスト）が扱いやすい場所に置く。置き場とファイル名は、検査を実装する #778 が決めて、第9章に書く。
- **H-2**: 設定ファイルのキーの名前。第3章〜第9章は、試作のキー（`layers.allow`・`publicEntry`・`entity`・`bannedPackages`・`cycles`・`codeShape.*`）を使い、試作に無い検査は、名前を付けずに内容で書いた。実装した課題（#778）が、実名を章へ書き足す。
- **H-3**: （済み）違反のメッセージには、Issue 番号ではなく、規約の決まりの番号と文書のパスを出す。設定ファイルの番号が規約に実在することを、テストで確かめる。作業は #778。9.4 と #778 に書いた（2026-12-17）。2026-12-20 追記: 章の冒頭の枠にだけ書いてあった6つの決まり（層の向きと、import しないパッケージ）に、番号を付けた（2.7・3.28・4.14・5.24・6.16・7.5）。中身は枠のままで、制約は足していない。決まりは118個になった。
- **H-4**: （済み。章から削った）7.3 の「渡すのは、その機能が使う値だけにする。設定の全体を渡さない」は、Issue に決定が無く、執筆のときに補ったものだった。#777 が決めているのは、DB に保存されたサーバーの設定の行だけ（6.4）。通常の設定にも同じ決まりを設けるなら、決定が要る。
- **H-6**: （済み）2.1 は、今の形（入口だけを置く。機能の組み立て、業務の判断、DB の操作を書かない。呼ぶ先と関数の数は絞らない）を決定にした。今の10ファイルは満たしていて、コードは変えない。#766 に書いた（2026-12-17）。
- **H-5**: （済み）呼び出し元の値だけを、`test/helpers` の共通の関数で作る。ほかのポートの偽物は、機能をまたいで共有しない（8.9。2026-12-23 決定）。作業は、上の 8.9 の行。
- **C-8**: 古い互換性の証拠と、照合の仕組みを、残すか減らすか。#787。#766 を閉じる前に判断する。減らす場合も残すものと、調べる対象は [後で判断すること](deferred.md)。減らすと決めた場合は、10.1 の3ファイルのうち、残すスクリプトが読み込まなくなったファイルを、対象から外せる。
- **H-7**: （済み）規約の文書と作業表も、パスを確かめるテストの対象に含める。`src/`・`test/` から始めて書くのは実在のファイルだけにし、リファクタの後にできるファイルは、層からの相対で書く。2026-12-20 の時点の41か所（行番号を付けた1か所を含む。行番号は除いて確かめる）は、すべて実在する。数は、文書を直すたびに変わる。README の「読み方」、10.3、#779 に書いた（2026-12-17）。
- 申し送り #786 は、閉じた（2026-12-17）。結論は 10.1 と 10.2 にあり、テストを足す作業は #779 に残る。
