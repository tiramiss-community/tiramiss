# 10. ファイルを動かすとき

この章は、`packages/backend-next` のファイルを、移す・改名する・分ける・まとめるときに守ることを書く。

この章で使う言葉は次のとおり。

- **現行の説明**: 今の仕組みを説明している文書。`packages/backend-next` の README と `AGENTS.md`、`docs/backend-next` の md（過去の記録にあたるものを除く。本家の不具合をまとめた `docs/backend-next/upstream-findings` の各文書は、現行の説明にあたる）、設計書（`docs/superpowers/specs`）。
- **過去の記録**: 書いた時点の事実を残している文書。互換性の証拠（`docs/superpowers/compatibility`）、計画、機能の台帳（`docs/superpowers/compatibility/backend-inventory`）、日付のある判断や測定の記録。`docs/backend-next` の md でも、日付や基点の commit を付けて、その時点の判断や測定を残したもの（例: `docs/backend-next/instance-read-361-readiness.md`）は、過去の記録にあたる。
- **契約テスト**: リポジトリのルートにある、`scripts/*-contract*.test.mjs`。互換性の証拠と、ファイルの内容を照合する。
- **確認用スクリプト**: `docs/superpowers/compatibility` にある、本家と比べるためのスクリプト。
- **例外の一覧**: 検査の、既存の違反を登録した一覧（→ 第9章）。

## 動かさないファイル

- **10.1 次の3ファイルは、今のパスから動かさない。通常の CI で動く確認用スクリプトが、パスを指定して読み込んでいる。**
  - `src/platform/database/data-source.ts`、`test/helpers/notes-list-source-database.mjs`、`test/helpers/email-fakes.ts`。
  - `data-source.ts` の `createDataSource` は、引数の形も変えない。
  - どうしても移すときは、`data-source.ts` と `notes-list-source-database.mjs` は、元のパスに、再 export だけのファイルを残す。`email-fakes.ts` には、この方法を使えない。スクリプトが、`.ts` のまま node で直接読み込むので、node の実行と型検査の両方を通る再 export を書けない。このファイルを移す必要が出たときは、移す前に、確認用スクリプトの側の扱いを決め直す。
  - 3ファイルが今のパスにあることは、unit のテストが確かめる。
- **10.2 確認用スクリプトは、書き換えない。**
  - スクリプトの内容が、互換性の証拠に記録されている。
  - スクリプトが読み込むファイルのうち、10.1 の3つのほかは、動かしても、関数の形を変えてもよい。変えると、そのスクリプトは、最新のコードでは動かなくなる。スクリプトを実行したいときは、ファイルを変える前の commit で行う。
    - あたるファイル: `src/modules/note/timeline-plan.ts`、`src/platform/id-codec.ts`、`src/platform/job-queue/connection.ts`、`src/platform/database` の `migrate.ts`・`moderation-log.ts`・`note-deleter.ts`・`role-update-audit.ts`、`test/helpers` の `database.ts`・`public-status-source.ts`・`admin-invite-comparison.ts`。
    - 読むのは、手で動かすスクリプトか、環境変数を指定したときだけテストが起動するスクリプト。テストが起動するスクリプト（`test/integration/admin-invites.test.ts`）を動かなくしたときは、テストの中の、そのスクリプトを起動する部分を、同じ PR で消す。
  - なぜ: 線引きは、「通常の CI が読むか」の1つだけにする。手で動かすスクリプトのために残すと、整理が、過去の比較の道具に縛られる。

## 一緒に直すもの

- **10.3 現行の説明に書かれたパスは、ファイルを動かす PR の中で直す。過去の記録は直さない。**
  - 現行の説明に書かれた `src`・`test` のパスが実在することは、unit のテストが確かめる。この規約と、リファクタの間の作業表も、対象に入る。
  - どちらにあたるかは、置き場ではなく、性質で決める（この章の言葉の説明）。過去の記録は、実在の確認の対象にしない。対象にしない文書は、名前を挙げて、確認のテストに書く。
  - なぜ: 現行の説明は、今の仕組みと食い違うと、読む人を誤らせる。過去の記録は、当時の事実を残すもので、今のパスに直すと、当時の記録でなくなる。
- **10.4 例外の一覧にあるファイルを動かすときは、一覧の行も、同じ PR で直す。**
  - 分ける・まとめるときは、行を付け替えてよい。違反の合計を増やさない（9.5）。
  - ファイルの名前の検査から外す一覧に載っているファイルも、同じ PR で直す。
- **10.5 `built` の内部のファイルを import する `.mjs` は、import 先を動かす PR の中で直す。**
  - 対象は、`test/fixtures` と `test/helpers` にある。型検査の対象にならないので、動かしても型エラーにならない。CI の process と integration で実行される。
  - `test` の `.ts` と `.mjs` に書かれた、backend-next の `built/….js` のパスに、対応する `src/….ts` が実在することは、unit のテストが確かめる。変数を含むパス（`built/entrypoints/${role}.js` など）は、ディレクトリの実在だけを確かめる。本家のファイルの写し（`.txt`）は、対象にしない。
- **10.6 モジュールのファイルを動かすときは、`public.ts` とテストの置き場も、同じ PR で合わせる。**
  - 別のモジュールへ移したファイルが外から使われるなら、移した先の `public.ts` に名前を並べる（5.19）。
  - 移したファイルを内部から直接 import する unit のテストは、移した先のモジュールのディレクトリへ移すか、`public.ts` を使う形に直す（8.1、8.2）。`public.ts` だけを使うテストは、置き場を変えなくてよい。
  - `composition` と `http` のファイルと、`platform/database` の、そのモジュールのためのファイルは、名前を、移した先のモジュール名で始める（3.1、4.1、6.20）。

## 互換性の証拠

- **10.7 既存の互換性の証拠、記録、契約テストは、書き換えない。差分の記録と、`scripts/compatibility-inputs/` への登録も、足さない。**
  - 契約テストは、次の4か所のうち、基準の commit にあるファイルを、基準の commit の内容で読む: `packages/backend-next` の下、`pnpm-lock.yaml`、`docs/backend-next` の下、`docs/superpowers/specs` の下。これらを動かしても、書き換えても、契約テストのファイルの読み取りは変わらない。
  - 基準の commit に無い、新しいファイルは、作業ツリーから読まれる。
  - 読み先の固定が効くのは、契約テストがファイルを読むときだけ。確認用スクリプトが `import` で読み込むファイルには効かない（10.1）。
  - なぜ: 証拠は、測った時点の内容と比べるもの。コードも、今の仕組みを説明する文書も、証拠に縛られずに、いつでも直せるようにする。
  - 基準の commit は動かさない。環境変数などで、基準を差し替える口を作らない。
  - 既存の記録どうしの整合と、観測データの中身は、契約テストが確かめる。測定の後に入った、記録していない変更は、検出しない。
  - 上の4か所の外のファイルは、今の内容が照合される（台帳 `docs/superpowers/compatibility/backend-inventory`、CI の定義、契約テストと補助のスクリプトなど）。
- **10.8 新しく作る証拠は、ファイルの内容を照合しない。本家の観測データと、それを読む vitest のテストにする。**

## 間違えやすいところ

選びやすい別の書き方と、判断に使う決まりの番号。

- `platform/database/data-source.ts` を、整理のために別のディレクトリへ移す → 10.1
- 移したファイルに合わせて、確認用スクリプトの import を直す → 10.2
- 契約テストが落ちると考えて、`docs/backend-next` の説明を、古い内容のまま残す → 10.3、10.7
- 互換性の証拠の md に書かれた古いパスを、新しいパスに直す → 10.3
- ファイルを移した後、例外の一覧の行を、次の PR で直す → 10.4
- ファイルを書き換えたので、差分の記録を `compatibility-inputs` に登録する → 10.7
