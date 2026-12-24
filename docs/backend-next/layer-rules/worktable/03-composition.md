# 作業表（第3章 `composition` の分）

規約の本文は、リファクタ（#766）が終わったときの形を書いている。この表は、今のコードと本文の違いと、それを直す課題を、本文の決まりの番号ごとに書く。

リファクタの間、新しい機能の実装は止める。新しい機能を足すための、途中の書き方は設けない。課題を分けて進めるために生じる途中の形と、それを解消する課題は、この表に残す。

行を消すのは、その行の作業と引き継ぎがすべて済んだとき。ほかの課題に作業が残るなら、その作業と課題を残す。未決の結論は、該当する章に反映してから消す。全部消えたらファイルごと消す。

パスは、特に書かない限り `packages/backend-next/src/` からの相対。行番号と数は `develop` の `428651dfa0` のもの。

## 課題の順序

決まっている順序は次のとおり。課題の番号と名前、PR の分け方、終わりの条件は、[全体の進め方](00-plan.md) にある。

```text
#785  互換性の証拠の読み先を切り替える
  ↓
#778  今のコードで守れる依存の決まりを検査に入れる。Logger・DiagnosticError を application へ移す
  ├─ #779 の先行分  integration 用の起動ヘルパを入れる
  └─ #794  追跡の仕組みを作る（#771 から切り出した作業）
        ↓ 両方が済んでから
      #768  資源の組み立てを composition へ移す
```

ほかに決まっている前後関係:

- #778 の Logger・DiagnosticError の移動は、#768 が8ファイルを `modules` へ移すより前。
- 中継の `idle` を消すのは、#771・#775・#776 のうち最後に終わった課題（全体の進め方の F48 と F60 が、先に消すものを除く）。
- `codeShape.errorIds` の検査は、F74 が、今の違反を例外の一覧に登録して入れる。
- #789（サーバーの設定とロールの材料の読み方をキャッシュへ切り替える）は、土台の F36・F43・F46・F61 の後に、各機能の PR が行う（Page の表示の分は F64）。ほかの PR では、F61 を除いて、読み方を変えない。
- `composition` の認可の材料の組み立てをつなぎ替えるのは、#772。呼び出し元を読む共通の関数（6.6）を作り、`composition` の手書きを消すところまで行う。#776 が受け持つと書いてある「ユーザーの行だけを読む関数」も、この1つの関数にまとまった（2026-12-22 決定）。#771 は、認可の材料の組み立てに触らない。
- #771 も、#778 の最初の検査（接続の型の別名を置く作業）と #794 の後に行う。#768 と #771 の前後は決まっていない。
- #768 が `user-mute.ts` の循環を解くには、`ipRateActor` を `platform` へ移す作業（#776）が、先か同じ変更で要る。
- 章に出てくる仕組みの実名（起動時の初期化の関数、追跡の公開口、接続の型の別名、検査の設定ファイル）は、実装した課題が、章へ書き足す。

これ以外の順序は決まっていない。着手の時期は、未決のことがすべて決まり、あとは成果物を作るだけになったとき（2026-12-17 決定。#766）。未決は、各章の作業表の「未決のこと」にある。着手の条件に数えるのは、方針か担当が決まっていない未決だけ（B-6・B-8・B-9、E-2、F-1、G-2〜G-4、H-3・H-5〜H-7）。この12件は、2026-12-20 にすべて決まった（H-5 は、このとき判断の時期だけを決め、中身は 2026-12-23 に決めた。8.9）。担当が決まっていて、その課題の実装のときに決める名前・形・対象の範囲（E-3・F-2・H-2）は、着手を妨げない（2026-12-17 決定）。[後で判断すること](deferred.md) の項目は、共通の契約に関わるものを、着手の前に決める（2026-12-22 決定）。対象は、全体の進め方の「着手の前に決めること」の表にある。表に関わる PR は、その行が消えるまで着手しない。D-1・D-2 は、決定が済んでいて、Issue の文言が食い違っているだけなので、数えない。

課題の間の途中の形（2026-12-20 決定。#766）:

- 2つの課題が同じ箇所を別の理由で直すとき、順は決めない。先に終わった側は、相手が受け持つ部分を、今の形のまま残してよい。
- 途中の形のために、新しい仕組み（両方の形に対応する口、中継の関数）を足さない。
- 残した途中の形は、この作業表に行として書き、解消する課題を名指しする。機能の PR は、1つの機能の課題をまとめて済ませるので、残せるのは、全体の進め方の「PR の一覧」が、後で直す PR を名指ししたものだけ。検査は、下の「検査の時期」と [検査に足す決まりと、消す例外](checks.md) のとおりに、残っている違反を例外の一覧に登録して入れる。

| 境目 | 先に終わる側 | 残してよい途中の形 |
| --- | --- | --- |
| #770 と #771 | #770 | `composition` のファイルが、直書きの定義を配列で返す（定義は、まだ `composition` にある） |
| #770 と #771 | #771 | 定義は `http` に移っているが、`composition` のファイルが、まだ自分で共通ルータを呼ぶ |
| #768 と #770 | #770 | `http-app.ts` が認証器を1つ作って、共通ルータに渡す（共有の部品の置き場は、まだ無い） |
| #768 と #770 | #768 | 認証器は共有の部品として1回だけ作られ、各ファイルが受け取って、自分の共通ルータの呼び出しに渡す |

追跡の仕組みと、置き換え前の待ち合わせが並ぶ間（#794）:

- 追跡は、資源の解放の中の1か所（6.14 の位置）で待つ。`http-app.ts` の待ち合わせの列（28件。並行に待っている）には登録しない。
- 置き換えていない機能の `idle`・`close` は、今の位置のまま残す。
- 待たずに起動した処理が、その中で別の待たずに起動する処理を始める関係（連鎖）にある部品は、同じ PR でまとめて追跡へ移す。片方だけを移すと、待ち終わった後に始まった処理が、誰にも待たれなくなる。連鎖があるかは、移す PR が確かめる（待たずに起動した処理の中から呼ぶポートが、待たずに起動するポートかどうかを見る。例: `actor-instance-registration.ts` は、登録の処理の中から、件数の増加とメタデータの取得を待たずに起動する）。連鎖の無い部品は、どの順で移してもよい。

終了の順（2026-12-20 決定。はじめの「資源の解放の1か所で待つ」だけでは、待ち漏れる処理が2種類あった）:

- キュー管理の操作（`modules/queue/admin.ts`）。今は、管理用の接続を `processes/http.ts` が、資源の解放より先に閉じ、その直前に `composition/queue-http.ts` が `admin.idle()` で待っている。queue の PR が、資源の組の接続を使う形に替え、操作を追跡へ移し、`admin.idle()` の待ちを消す。接続が、追跡を待った後に閉じるので、HTTP の停止の側では待たない（3.3、6.14。2026-12-23 決定）。それまでは、今の待ちを残す。
- タイマーや購読から始まる処理（`platform/meta-cache.ts` の定期の取得、`platform/channel-relation-cache.ts` のイベントからの更新、`platform/note-antennas.ts` の購読からの削除）。今は、部品の `close` が、起動元を止めて、自分の分を待つ。追跡へ移すと、待ち終わった後も起動元が生きている。追跡に「待つ前に呼ぶ、起動元を止める処理」を登録する口を足す（#794）。この3つの部品を移す #776 が、`close` を「起動元を止める」と「解放する」に分け、前者を追跡に登録する。
- 追跡は、待っている間に登録された処理も含めて、実行中の処理が無くなるまで待つ（#794）。
- 変わる挙動: タイマーと購読が止まる時点が、各部品の解放の番から、追跡を待つ前へ早まる。待たれる処理の範囲は変わらない（全体の進め方の「挙動を変えると決めた箇所」）。
- 採らなかった案: この2種類を追跡へ移さず、今のまま部品が自分で待つ（終了の順は変わらないが、「待たずに起動する処理は追跡に登録する」に例外が2種類増え、終了の順が部品の登録順に頼ったままになる）。

どの課題にも共通の条件（着手の前に確かめること、検査の行を済みにすること、完了条件）は、[全体の進め方](00-plan.md) にある。

## 決まりごとの、今の状態と直す課題

### 組み立ての形

| 決まり | まだ無いもの | 今の状態 | 課題 |
| --- | --- | --- | --- |
| 3.1 | — | `*-http.ts` 74本のうち、ディレクトリ名と同じものが33、ディレクトリ名で始まるものが19、どちらでもないものが22（`pages-http.ts` → `page`、`admin-emojis-http.ts` → `emoji`、`outbox-http.ts` → `federation` など）。`3aeba0cad0` での仕分けは、下の「名前の仕分け」 | HTTP の結線の改名は #771。HTTP 以外で `composition` に残るものの改名は、そのファイルを扱う課題（#768 が名指ししたものは #768、それ以外は #771）。全体の進め方の F75 が `drive/attached-notes.ts` を `note` へ移すと、`drive-files-http.ts` が使う定義 `drive-attached-notes-api.ts` の所属も変わる。名前と結線は、drive の段階2が直す |
| 3.2 | — | HTTP だけで使うのに分かれている機能が3つある。Role（組み立てが `role.ts`・`role-crud.ts`・`role-unassign.ts`、結線が `role-http.ts`）、`account-email.ts`、`note.ts`（結線は `note-routes.ts`）。今の `note-http.ts` は HTTP アプリ全体の再公開で、テスト30ファイルが import している | 1ファイルにまとめるのは #771。追跡を移すと状態が残らなくなる `default-role-policies.ts`（#771）と `instance-admin.ts`（#768 と #771 のうち後に行う側）も、`role-http.ts`・`instance-admin-http.ts` にまとめて `RuntimeResources` から外す。テストの直し方は3通り。組み立ての関数を直接呼ぶ integration の4ファイル（`role-application`・`role-crud-primary`・`account-email`・`note-application`）は、import 先だけを変える。今の `note-http.ts` の再公開を使う30ファイルは、import 先を `http-app.ts` に変える。`resources.defaultRolePolicies`・`resources.instanceAdministration` を読む3ファイル（`default-role-policies.test.ts`・`instance-audit.test.ts`・`instance-admin.test.ts`）は、資源の項目が無くなるので、まとめた先の関数を使う形に書き換える。`test/unit/composition/http-app.test.ts` は、再公開と元が同じ関数であることを確かめているので、再公開をなくすときに、確かめる内容を直す |
| 3.3 | — | `user-mute.ts` と `channel-mute.ts` は、組み立てと HTTP への結線を1ファイルに持つ | 分けるのは #768。HTTP の側は #771。`user-mute.ts` の中の、ロールの選択とポリシーの評価の置き換えは #772。キュー管理の接続（`queue-http.ts` が開いている10本）を、資源の組の接続に替えるのは、queue の PR（第6章の作業表「直すときに守ること」）。統計は、今のまま `processes/http.ts` が開いて閉じる |
| 3.4 | — | `composition/*-job.ts` が7本。名前がモジュール名で始まるのは `retention-job.ts` だけ。引数と戻り値も揃っていない。登録は `queue-workers.ts` が行う | 名前を `<モジュール名>-<ジョブ名>-job.ts` にする（3.1。`clean-charts` → `chart-clean`、`clean-remote-notes` → `maintenance-clean-remote-notes`、`daily-cleanup` → `maintenance-daily-cleanup`、`deliver` → `federation-deliver`、`poll-ended` → `notification-poll-ended`。新しく分けるのは、`announcement-archive`・`chart-resync`・`system-webhook-deliver`・`user-webhook-deliver`。`expired-mutings` → `maintenance-expired-mutings`。手順は `modules/maintenance` へ移す（5.25））。引数を 3.11 の形に揃える（`deliver-job.ts` は資源の全体を受け取っている）のと、`clean-remote-notes-job.ts` の Redis のコマンドを移すのは #771。処理器の枠（ジョブの入力の検証とログを共通にする関数）をまとめるのは #776。`queue-workers.ts` の中の DB 操作を移すのは #771。`queue-workers.ts` は、ユーザー用とシステム用の webhook の処理器（`queue-workers.ts:105-116`）を、自分で組み立てている。この組み立てを `*-job.ts` へ分けるのも #771（「`queue-workers.ts` には組み立てを直接書かない」）。処理器の枠で包む処理と登録は `queue-workers.ts` に残す。キューごとの待ち合わせ（`drains`）は無くす（5.5。直し方は、第5章の作業表「直すときに守ること」） |
| 3.5 | — | `composition` で配列を返すファイルは0。55ファイルが自分で `createApiEndpoints` を呼ぶ。`http` の側は、配列を返すファイルが21、単一の定義を返すファイルが2、自分で共通ルータを呼ぶファイルが8（`public-emojis-api.ts` は21と8の両方に入る） | #770。`composition` に直書きした定義を `http` へ移すのは #771 |
| 3.6 | 組み立てを `create-runtime.ts` から呼んで束ねる処理。組み立てを外した、接続だけの `platform` の関数 | `create-runtime.ts:10-18` は logger を用意して `connectResources` を呼ぶ。機能は組み立てていない。組み立ては `platform/connect-resources.ts` の `initialize`（L127-606）にある | #768 |
| 3.7 | 全機能の一覧と、共通ルータの1回だけの呼び出し。名前が重複した定義を起動時にエラーにする処理 | `http-app.ts` が、機能ごとの Hono を `.route('/', …)` で1つずつ登録する（主に L125-200）。待ち合わせは L201-234 で登録する。queue の API は、`composition/queue-http.ts` が自分で共通ルータを呼び、`processes/http.ts` が Hono として `createBackendHttpApp` に渡している | #770。queue の API も、エンドポイントの配列で渡す形に変える（テストの偽の queue も直す）。認証器を1回だけ作るのは 3.9 の行 |
| 3.8 | — | `create-runtime.ts` が Inversify を使う | #769。`create-runtime.ts` の登録と取り出しと、`package.json` の `inversify` を消す（`reflect-metadata` は TypeORM が使うので残す）。ルートの `pnpm-lock.yaml` も変わるが、#785 の固定の範囲なので、差分の記録は足さない。文書も直す。`docs/backend-next/GOALS.md` の目的文から InversifyJS を外す。`packages/backend-next/AGENTS.md` の3か所（Inversify への言及、「接続とDIは各子が作る」、「HTTP・DIなしで」）を改める。基本設計（2026-10-15）は書き換えず、日付と理由を付けた注記を足す。「業務コードに DI コンテナを持ち込まない」は残す |

### 共有の部品

| 決まり | まだ無いもの | 今の状態 | 課題 |
| --- | --- | --- | --- |
| 3.9 | 共有の部品をまとめて作る関数と、その置き場。監査ログを待たずに書く共通のポート | 各機能のファイルが自分で作る。`composition` の中で、`createIdCodec` を呼ぶのが68ファイル、`createTokenAuthenticator` が60ファイル、`createApiRateLimiter` が15ファイル。認証器は `platform/database/streaming.ts:24` でも作る。`RuntimeResources` には、どの部品も載っていない。連合先の台帳とメタデータの取得は、worker のプロセスに2つずつできる（`deliver-job.ts:23-24` と `platform/connect-resources.ts:439-440`。`3aeba0cad0`）。台帳はメモリにキャッシュを持つ | #768（資源の組ごとに1回作る）。連合先の台帳とメタデータの取得は、1つだけ作って資源の組に載せ、配送のジョブはそれを受け取る（federation の段階2）。共通ルータへ渡すのは #770。監査のポートの形は #775。`ipRateActor`（`flash-http.ts:70`）を `platform` へ移すのは #776 |
| 3.10 | 土台をまとめる `composition` のファイル | `connect-resources.ts` の中で個別に作る（内部イベント L271-277、meta のキャッシュ L302-303、配信用の発行口 L239-269・L395、タイムラインのキャッシュ L414）。内部イベントの購読の側は `RuntimeResources` に出ていない | #768 |
| 3.11 | — | `RuntimeResources` の全体を受け取るファイルが32 | #768。資源を作る側の3ファイルから `RuntimeResources` の import をなくす。`user-mute.ts`・`channel-mute.ts` は、結線を `<機能>-http.ts` へ分ける。`channel-follow.ts` は結線を持たないので、`openChannelFollowing` の引数を個別の引数に直す。`user-mute.ts` は `flash-http.ts` の `ipRateActor` を import していて、ここからも循環する。`ipRateActor` を `platform` へ移す作業（#776）を、先か同じ変更で行う。ジョブの組み立ての引数（`deliver-job.ts` など）は #771 が直す（3.4 の行） |
| 3.12 | 3.9 の関数（戻り値から型を導く元） | `createdAtFromId` などの形を手で宣言するファイルが7（`role.ts:14-17` を含む） | #768 |
| 3.15 | 型の付いた差し替え用の引数。反映し忘れを検出する仕組み。テストの共通の起動ヘルパ | `createRuntime` も `connectResources` も差し替えを受け取らない。`test/integration` で `connectResources` を直接呼ぶのは157ファイル。`vi.spyOn(resources…)` は55ファイル・109か所。`src` のパスを文字列で書いた `vi.mock` は unit に17か所、integration に3か所 | #768（引数と、検出の unit テスト）。#779（起動ヘルパ） |
| 3.16 | `composition` から解放処理を登録する口。解放の宣言の漏れを型エラーにする検査 | 登録の仕組み `ResourceScope`（`platform/resource-scope.ts:5-37`）はある。本番のコードで使うのは `connect-resources.ts` と `processes/lifecycle.ts` だけ。`connect-resources.ts` の登録は32か所で、形は揃っていない（返した `close` を登録する形が21、生成関数が登録口を受け取る形が4、その場に書いた関数が5、その他が2） | #768 |

### 組み立てに書かないもの

| 決まり | まだ無いもの | 今の状態 | 課題 |
| --- | --- | --- | --- |
| 3.17 | — | `composition` で Entity を import するファイルが16。`composition` の中で DB を読み書きしている（例 `queue-workers.ts:108` の `MiWebhook` の更新）。Redis のコマンドを直接呼ぶファイルが7つある（3.21） | #771、一部 #768。認可の材料の読み取りに伴うもの（`readActor` の手書きのための `MiUser` の import。`antenna-management-http.ts`・`antenna-read-http.ts`・`clip-management-http.ts`・`user-lists-http.ts`）は #772。`chat-rooms-http.ts` の `MiUser` の import は、`readMoved` を無くす PR で消える（3.19 の行）。Entity の値が `modules` へ渡る箇所は #777 |
| 3.18 | — | ポートを順に呼ぶ手順が `composition` にある（#768 が `modules` へ移す8ファイル。`posting-antennas.ts` など） | #768 と #771。ファイルごとの行き先は、下の「ファイルごとの行き先」 |
| 3.19 | 接続の項目の検査（#778 の最初の検査。3.21 と同じ検査） | `3aeba0cad0` で、検査に当たる DB の参照は53件・17ファイル（`getRepository` 22、`transaction` 3、`createQueryBuilder` 1、`posting-search.ts` の `findOneBy` 1。残りの26件は、`getRepository` と `createQueryBuilder` の結果に続けて使う `findOneByOrFail`・`update`・`insert` など） | #771（9ファイル・33件）。#772（4ファイル・10件。認可の材料の読み取り `readActor` の手書き: `antenna-management-http.ts:23`・`antenna-read-http.ts:24`・`clip-management-http.ts:43`・`user-lists-http.ts:25,36`）。`readMoved` を無くす PR（`chat-rooms-http.ts` の2件。呼び出し元を読む共通の関数ができた後に、chat の PR が無くす。第5章の作業表 5.9）。#768（8件。`favorite-achievements.ts` 5、`instance-admin.ts` 2、`posting-search.ts` 1）。例外の行は、その違反を消した課題が、同じ PR で消す（[検査に足す決まりと、消す例外](checks.md)） |
| 3.20 | `platform` が公開する接続の型 | `typeorm` を import するのは17ファイル。型だけが14、値（`In`・`IsNull`）が3。`role.ts:9` も含む | 置き換えは #771（型だけの14のうち9。値の3は DB 操作を移すと消える）。残りの5は #768。型の別名を置くのは #778 の最初の検査を入れる作業（#785 の直後。#768・#771 より先） |
| 3.21 | Redis の接続にあたる、`platform` が公開する型 | `3aeba0cad0` で、検査に当たる Redis の参照は14件・7ファイル（`chat-rooms-http.ts` 4、`clean-remote-notes-job.ts` 3、`antenna-read-http.ts` 2、`reversi-play.ts` 2、`list-role-timelines-http.ts`・`default-role-policies.ts` の `publish`・`test-controls-http.ts` の `flushdb` が各1）。`ioredis` の型を import するのは4ファイル（`default-role-policies.ts`・`federation-keys.ts`・`posting-notifications.ts`・`user-mute.ts`） | コマンドを `platform` へ移すのは #771。型の別名を置くのは #778 の最初の検査を入れる作業（3.20 と同じ）。型の置き換えは、そのファイルを扱う課題（#771 か #768） |
| 3.22 | 呼び出し元の行を読み、ロールの評価を後から行える `platform/database` の関数（今は `composition` の27ファイルと `platform` の28ファイルが `modules/role` を import して、それぞれつないでいる）。材料と基準時刻から、事実とポリシー値をまとめて返す `modules/role` の関数。共通ルータが基準時刻を渡す仕組み | `readRoleAuthorizationFacts`（`platform/database/role-authorization-facts.ts:12-38`）と `roleAccessFacts`（`modules/role/access.ts:14-27`）はある。前者は、ユーザー、サーバーの設定、ロール、割り当ての4クエリを順に待つ。ポリシー値は `selectApplicableRoles` と `evaluatePolicies` を各所で手書きしている。`readActor` は機能ごとのストアに個別にあり、`composition` に直書きしたものもある（例 `antenna-read-http.ts:24`）。レート制限の消費を、`composition` の15ファイルがポートとして作っている | 関数は #772（全体の進め方の F42（型と窓口）と F43（関数））。基準時刻を渡す仕組みは #775。`composition` の各ポートのつなぎ替えと、レート制限のポートの撤去は、機能の PR が行う |
| 3.23 | DB の経路とキャッシュの経路を、同じ型で渡せる読み取り関数（今は結果の形が違う） | DB の経路を呼ぶのは、定義のファイルを除いて44ファイル（`composition` が27、`platform/database` が17）。キャッシュの経路 `resources.roleMaterials` は、ノートの作成、下書き、ロールのタイムライン、アバターの飾りの一覧が使う。サーバーの設定の今の状態は、第6章の作業表の 6.4 | 読み取り関数を同じ型にするのは #772。トランザクションの外で DB の経路を使う箇所を、キャッシュへ切り替えるのは #789（各機能の PR） |
| 3.24 | 資源の組ごとに1つ持つ追跡の仕組み。それを使う、待たずに起動するポートの `platform` の側の実装 | `composition` の30ファイルが、`Set` と待ち合わせ（`idle` か `close`）を自分で持つ。`http-app.ts:201-234` が28件の終了処理を登録する。そのうち clip の1件は、`modules/clip/updates.ts` が持つタイマーの停止を兼ねる | 追跡の仕組みは #794。ポートの実装は、使う側の課題が作る: 監査のポートは #775、それ以外（stream や内部イベントの発行、通知など）は、その `Set` を消す課題（HTTP の結線と `default-role-policies.ts` は #771、HTTP 以外の9ファイルは #768、`modules` の4ファイルは #775、`platform` の置き換えは #776）。使う側の置き換えは、`composition` の HTTP の20ファイルと `default-role-policies.ts` が #771、HTTP 以外の9ファイルが #768、`platform` が #776、`modules` が #775。28件の登録を消す内訳は、下の「待ち合わせを消す順」 |

### 起動時の初期化

| 決まり | まだ無いもの | 今の状態 | 課題 |
| --- | --- | --- | --- |
| 3.25〜3.27 | 定期ジョブをまとめて登録する `platform/job-queue` の関数。初期化をまとめる `composition/initialize-runtime.ts` | 定期ジョブの登録は `connect-resources.ts:340-353` にあり、`upsertJobScheduler` を直接呼ぶ。meta の先読みと予約の復元は `processes/lifecycle.ts:31-32` にある。今の順は、接続、一部の資源の組み立て（内部イベント、meta のキャッシュなど）、ジョブキューの接続、定期ジョブの登録、残りの資源の組み立て、migration の確認、先読みと復元 | #768。2つの関数を作るのは F49、登録を初期化の関数へ移すのは F68。ジョブキューの接続の前にある組み立ての一部（`connect-resources.ts` L271-316。`internalEvents`・`channelFollowing`・`userMuting`・`channelMuting`・`systemWebhooks`・`avatarDecorations`・`meta`・`defaultRolePolicies`・`roleMaterials` の9つ）は、F50 が、接続の後へ動かす。接続には、DB・Redis・ジョブキューの接続までを含める |
| 3.28 | — | `composition` から `processes`・`entrypoints` への import は0件 | —（検査は #778。例外なしで入る） |

### 名前の仕分け（3.1）

`3aeba0cad0` で、名前がモジュール名で始まらないファイル。`composition/*-http.ts` は77本中23本、HTTP 以外は46本中31本。名前の「まとまり」の部分は、改名する PR が決める。

| 扱い | ファイル（`.ts` は省く） |
| --- | --- |
| 検査から外す（9.7） | 全体を束ねるもの: `create-runtime`・`http-app`・`cli`。名前が偶然 `queue` で始まる `queue-workers` も、同じ一覧に書く。対応するモジュールが無いもの: `static-assets-http`。共有の部品: `outbound-http`。F49 と F56 が作る、`composition/initialize-runtime.ts` と共有の部品のファイル |
| 改名する `*-http`（21本） | `federation`: `actor-http`・`featured-http`・`follow-collections-http`・`instance-admin-http`・`instance-read-http`・`outbox-http`・`webfinger-http`。`note`: `featured-notes-http`・`list-role-timelines-http`・`public-timelines-http`。`emoji`: `admin-emojis-http`・`public-emojis-http`。`invite`: `admin-invites-http`・`invites-http`。`announcement`: `announcements-http`。`avatar-decoration`: `avatar-decorations-http`。`page`: `pages-http`。`search`: `user-search-http`。`stats`: `public-stats-http`。`user-list`: `user-lists-http`。`moderation-logs-http` は、F33 が作るモジュールの名前に合わせる。モジュールの名前が `moderation-logs` になれば、改名は要らず、例外にも登録しない |
| 名前は検査を通るが、中身が別のモジュールのもの（3本。例外の一覧には載らない。そのファイルを扱う機能の PR が改名する） | `federation`: `emoji-http`。`note`: `channel-timeline-http`。`search`: `note-search-http` |
| 改名する HTTP 以外（11本） | `federation`: `ap-request`・`deliver-job`・`local-actor-materials`・`local-actor-tags`・`remote-emojis`。`maintenance`: `clean-remote-notes-job`・`daily-cleanup-job`・`expired-mutings-job`。`chart`: `clean-charts-job`。`notification`: `poll-ended-job`。`role`: `default-role-policies` |
| ほかの層へ移すか、まとめて無くす（17本。`composition` に配線が残るときは、モジュール名で始める） | `note`: `posting-antennas`・`posting-featured`・`posting-hashtags`・`posting-notifications`・`posting-role-timelines`・`posting-search`・`posting-timelines`。`chart`: `posting-note-charts`。`stream`: `posting-websocket`。`note-personal-state`: `favorite-achievements`。`federation`: `actor-instance-registration`・`instance-admin`・`published-activity`・`published-note`・`remote-users`・`user-hashtags`。Z03 が消すもの: `http-app-work` |

### ファイルごとの行き先（3.17〜3.19）

行き先の基準は3つ。DB を読む・書く部分は `platform/database` へ、ポートを決まった順で呼ぶ手順は `modules` へ、残りは配線として `composition` に残す。

#768 が受け持つもの（`.ts` は省く）:

| 行き先 | 対象 |
| --- | --- |
| `modules/note` | `posting-antennas`・`posting-featured`・`posting-hashtags`・`posting-timelines`・`posting-role-timelines` |
| `modules/chart` | `posting-note-charts` |
| `modules/federation` | `user-hashtags`・`actor-instance-registration` |
| `platform/database` | `posting-search`、`favorite-achievements` の DB 操作（判定、トランザクションの範囲、通知の手順、イベントの内容は、`modules/note-personal-state` の後処理の UseCase へ。5.5、5.15）、`posting-notifications` の材料の読み取り（通知を保存した後の判断、整形、発行の手順は、`modules/note` の後処理の UseCase へ。note の段階1）、`instance-admin` の Entity の読み取り |
| `composition` に配線を残す | `channel-follow`・`channel-mute`・`user-mute`・`instance-admin`・`remote-emojis`（追跡を `platform` の仕組みに替える。`channel-mute` と `user-mute` の、期限の切れた行を消す手順 `eraseExpired` は、残さずに `modules/maintenance` へ移す。5.25） |

HTTP 以外の実行時の部品で、追跡を #768 が置き換えるのは9ファイル（`user-hashtags`・`actor-instance-registration`・`channel-follow`・`channel-mute`・`user-mute`・`instance-admin`・`remote-emojis`・`favorite-achievements`・`reversi-setup-stream`）。作業表は、これを「HTTP 以外の9ファイル」と呼ぶ。

#771 が受け持つもの（上の表と、HTTP 以外の9ファイルに無い、`composition` のファイルの全部）:

| 行き先 | 対象 |
| --- | --- |
| `modules`（手順） | `published-note`・`published-activity`・`remote-users`。`remote-users` は配線と手順が混ざっている。分け方は実装時に決める |
| 読み取りは `platform/database`、整形は `modules`（UseCase か共通の手続き。5.15、6.5） | `*-http.ts` の7ファイル（`user-pins`・`note-draft`・`channel-management`・`reversi-read`・`featured`・`outbox`・`emoji`）と、`user-detail`（整形を呼ぶ手順は、`modules/user-detail` の共通の手続き）・`note-routes`・`reversi-play`・`local-actor-tags`、`reversi-setup-stream` の `pack` の口 |
| `platform/database`（DB の直接の操作） | `account-email`・`user-detail`・`http-app`（`MiUserIp` の挿入）・`queue-workers`（`MiWebhook` の更新） |
| `http`（直書きの定義） | `*-http.ts` の38ファイルと、`channel-mute`・`user-mute` の HTTP の側 |

`posting-websocket` も #771 が扱う。`reversi-setup-stream.ts` には、#768（コマンドの振り分けとタイマー）と #771（`pack` の口）の両方の作業がある。`instance-admin` は、#768 の後、状態が無くなった時点で `instance-admin-http.ts` にまとめる（3.2 の行）。

基準形の Role（`role.ts`・`role-crud.ts`・`role-unassign.ts`・`role-http.ts`・`default-role-policies.ts`）も、3.1（`default-role-policies.ts` の名前）・3.2・3.5・3.9・3.12・3.19・3.20・3.21・3.22・3.24 をまだ満たしていない。3.22 は、`default-role-policies.ts:42` が、材料の読み取りと評価を自分でつないでいる箇所。`role-http.ts` には、エンドポイント定義の直書きも1つある（#771 が直す）。

## 直すときに守ること

決まっている、作業の制約。

**挙動**

- 起動の順を変えるのは、F50（組み立ての位置）と F68（定期ジョブの登録の位置）だけ（3.6、3.25〜3.27）。変わることは、全体の進め方の「挙動を変えると決めた箇所」に書いたものだけにする（#768）。起動の途中で失敗したときは、解放の完了を待ち、起動に失敗した元のエラーを投げる。`cleanup.failed` を記録するのは、解放そのものに失敗した場合だけ（今と同じ）。
- 定期ジョブの登録を、初期化の関数へ移すとき（F68。2026-12-23 決定）。
  - 初期化の中の順は、定期ジョブの登録、meta の先読み、予約の復元。1つずつ、完了を待ってから次へ進む。
  - 登録する6件の名前・時刻・中身と、不要な登録の削除は変えない。全プロセスが起動のたびに登録するのも変えない（本家と同じ）。
  - 接続の関数から消すのは、登録の途中の失敗を、接続を失ったエラーに替える処理だけ。ジョブキューの接続の直後と、組み立ての最後にある、接続を失ったかの確認は残す。
  - 資源の組に、定期ジョブを登録する口を1つ載せる。中身は、F49 が作った `platform/job-queue` の関数に、資源の組の `system` のキューを渡したもの。初期化の関数は、それを呼ぶだけにし、別の接続を開かない。
  - お知らせの保管の組み立ては状態を持たないので、資源にしない（3.3）。announcement の PR が、`RuntimeResources` から外し、初期化の関数とジョブの組み立てが、それぞれ組み立てる形にする。それまでは、今の資源を使う。
  - 直すテスト（確かめる内容は、書いてあるもののほかは変えない）:
    - `../test/unit/lifecycle.test.ts`: 呼ぶ順に登録を足す。migration が未適用のとき、登録しないことと、登録に失敗したら、資源を解放し、役割を始めずに、元のエラーで終わることを確かめる。
    - `../test/unit/worker-startup.test.ts`: 偽の `resources` に、登録に使うものを足す。
    - `../test/integration/resources.test.ts`（登録の失敗の2件）: 接続の関数ではなく、起動の全体を通して確かめる。接続を失っていた場合の期待値は、元のエラーに替える。接続が残らないことの確認は残す。このファイルの DB には migration が適用されていないので、先に `migrateDatabase` を呼ぶ（呼ばないと、登録の前に `MIGRATION_HISTORY_MISSING` で終わる）。
    - `../test/unit/remote-emoji-resources.test.ts`（2件）: 登録の内容と、不要な登録の削除を待つことの確認を、登録の関数の unit テストへ移す。
    - `../test/integration` の `system-schedulers`・`chart-clean`・`chart-resync`・`daily-cleanup`・`retention`・`expired-mutings`・`remote-note-cleanup`: 接続しただけで登録されていることを前提にしている。接続の後に、登録の関数を呼ぶ。2つ目のプロセスの起動を、もう1回の接続で表している箇所（`retention`・`expired-mutings`・`system-schedulers`）も同じ。
- サーバーの設定とロールの材料の読み方（キャッシュの有無、プライマリ・レプリカの使い分け）を変えるのは、F61 と、F64（Page の表示の分）と、機能の PR だけ。DB かキャッシュかの切り替えは、機能の PR が、自分の機能の分を行う（3.23）。キャッシュが値を読む先（プライマリ）と、購読が切れている間の扱いは、F61 が変える（6.17）。
- 監査: 40種とも、待たずに書く（5.14。始める位置は、保存の後。`clearQueue` と `promoteQueue` の2種は、操作そのものを待たないので、今と同じく、操作を始めた直後。今、トランザクションの中で待っている5種の直し方は、第5章の作業表）。失敗時のログの名前と、書き始める時点は、待たずに書いている35種は今と同じもの、5種は第5章の作業表に書いたものを、機能ごとに指定する。
- 待たずに起動する処理: 始める時点を変えない（1マイクロタスク遅らせて始めている箇所は、その形を保つ。例外は、連合への配送に成功した後の記録だけ。第5章の作業表「直すときに守ること」）。失敗のログは、イベント名と項目の並びを変えない。
- 停止: 機能が持つ停止の順を保つ。`clip-management-http.ts` は、末尾の送信タイマーを止めてから処理の完了を待つ。タイマーは追跡の仕組みの「遅らせて起動する」へ移す（#771）。取り消す時点が資源の解放のときへ遅れる（全体の進め方の「挙動を変えると決めた箇所」）。HTTP の停止から取り消しまでの間に発火した送信は、取り消されずに送られ、完了は待たれる。`user-mute` は、停止後の呼び出しを `User muting is closed` で拒否する。リバーシは、未発火のタイマーを取り消し、実行中の処理を待つ。
- 例外: ユーザーが見つからないときの応答は、認証失敗（`AuthenticationFailed`）に揃える。`composition` の5ファイルで、今の応答から変わる（#776）。

**範囲**

- #768 が8ファイル（`posting-*.ts` の6本、`user-hashtags.ts`、`actor-instance-registration.ts`）を `modules` へ移すとき、手順を後処理の UseCase か共通の手続きの形（5.1、5.5）に直し、呼び出し側も合わせる。始める順、失敗の扱い、保存する値は変えない。形を直すほかに要るのは、`platform` の型の参照をポートの型に置き換えること（`posting-antennas.ts`・`posting-timelines.ts`・`posting-role-timelines.ts` のキャッシュの型、`posting-timelines.ts` の読み取りの型（`platform/database/note-timelines.ts` の `createNoteTimelineReader`）。`user-hashtags.ts`・`actor-instance-registration.ts` の logger は、`application` の `Logger`）と、`HashtagMention`・`HashtagRankingSettings` を `modules/hashtag` へ移すこと。8ファイルのうち7つは、今 `platform` を import している（9行）。5行（`DiagnosticError` 3、`Logger` 2）は、#778 の最初の作業で消える。#768 が移す時点で残るのは、上の3ファイル・4行。`DiagnosticError` を投げる3ファイル（`posting-hashtags.ts`・`posting-featured.ts`・`user-hashtags.ts`）は、`application` から import する。移した先の自分の `public.ts` への import は、内部のファイルへの import に替える。外から使う名前は、移した先の `public.ts` に並べる（#773）。
- リバーシは別に扱う（#768）。WebSocket のコマンドの振り分け（メッセージの種類と中身の形を確かめて、操作を呼ぶ処理）を `modules/stream/reversi.ts` へ移し、`composition/reversi-setup-stream.ts` は組み立てだけにする。渡し先は `command(...)` の1つではなく、操作ごとの関数にする。`modules/stream` の既存のコードと、その単体テストに変更が入る。3秒後に対局を始めるタイマーは、追跡の「遅らせて起動する」へ移す。
- UseCase のポートと、その unit テストは、規約の形に合わせて、機能の PR が直してよい。確かめる内容（応答、保存結果、始める順）は減らさない。`composition` の作業に伴ってポートが変わると分かっているのは、詳細表示を使う6つの UseCase の `MiDetailedUserReader`（全体の進め方の user-detail の行）、clip のタイマー（`modules/clip/updates.ts` と `test/unit/clip/management.test.ts`）、Outbox が読むタイムラインを `modules` で選ぶための変更（6.11。`modules/federation/local-outbox.ts` の `readTimelineIds`。ポートと、その unit テストを合わせて直す）。組み立て・再公開・登録の場所・終了時の待ち合わせを直接確かめているテストは、変更後の形に合わせて直す。
- 通常の CI で動く確認用スクリプトが読み込む3ファイル（10.1）は、今のパスに残す。`platform/database/data-source.ts` の `createDataSource` の引数の形を保つ。
- 文書からのパスの参照は、現行の説明にある `src`・`test` へのものだけを、ファイルを移す PR の中で直す。過去の記録（10.3。互換性の証拠、過去の計画、台帳、日付のある判断や測定の記録）は変えない（#779）。

**テスト**

- #768 より先に、`src` の側へ差し替え用の引数を作らない。
- テストが `resources.dataSource` でデータを入れたり確かめたりする部分は変えない。
- #768 で組み立て方を変えるとき、組み立ての後の `vi.spyOn(resources.<機能>)` が効くかを確かめる。
- #768・#771 で、引数で差し替えられる形にできたものは、`vi.mock` をやめる。

**待ち合わせを消す順**

- 機能ごとの `idle` は、代わりの待ち合わせが動くことを確かめてから消す。`http-app.ts` の28件の登録のうち、中継でないものは17件（自分の実行中の処理だけを待つ16件と、clip の1件）。このうち9件は、監査の書き込みも一緒に待っている。監査のポートの実装は #775 が作るので（B-8）、内訳は次のとおり（2026-12-20 に数え直した。はじめは「#771 だけで消せるのは17件」と書いていた）。
  - #771 だけで消せる: 8件（`antennaManagement`・`antennaRead`・`userWebhooks`・`userPins`・`registry`・`drafts`・`galleryLists` と、clip）。
  - #775 だけで消せる: 3件（監査だけを待つ `chatRooms`・`adAdmin`・`gallery`）。
  - #771 と #775 の両方が終わったときに消える: 6件（監査とほかの処理を一緒に待つ `fileMutations`・`systemWebhookAdmin`・`avatarDecorationAdmin`・`adminEmojis`・`adminInvites` と、監査のほかに `flash-lists-http.ts` の待ち合わせを中継する `flash`）。
  - 7件は `modules` の追跡を中継していて #775 を、4件（`folders`・`ipLog`・`reversi`・`announcements`）は `platform` の追跡を中継していて #776 を待つ（`announcements` は、監査も待っているので #775 も待つ）。この11件と、中継の `idle` だけを持つ `*-http.ts` の8ファイルは、#771・#775・#776 のうち最後に終わった課題が消す。全体の進め方の F48 が `ipLog` を、F60 が、ページの書き戻しだけを待っている5件（`userMuteList`・`pinnedUsers`・`moderationLogs`・`adminUsers`・`userSearch`）を、先に消す。

直すときに一緒に変わる共有のテスト:

- `../test/unit/composition/http-app.test.ts`: 経路の一覧。登録の順まで照合している。
- `../test/unit/composition/queue-workers.test.ts`: ジョブの一覧。偽の `resources` は `dataSource` が空。
- `../test/unit/lifecycle.test.ts`、`../test/unit/worker-startup.test.ts`: 起動で呼ぶ順の照合と、偽の `resources`。
- `../test/integration/resources.test.ts`、`../test/integration/system-schedulers.test.ts`: 起動の手順と、定期ジョブの鍵の一覧。#768 が中身を書き換える。
- `../test/helpers/backend-http-fixture.ts`: HTTP のテストが使う、項目の少ない偽の `resources`。
- `idle` を呼ぶテスト（HTTP 以外の9ファイルの分が約70か所。`resources.userMuting.idle()`・`resources.channelMuting.idle()`・`resources.instanceAdministration.idle()` などの形）と、`drainHttpAppWork` を使うテスト（integration が60ファイル・183回、unit が1ファイル・3回）。

## 検査の時期

`packages/backend-next/eslint.config.js` に、依存の規則はまだ無い。解消した例外は、解消した PR で一覧から消す。

| キー | 走り始める時期 | `composition` の既存の違反の扱い |
| --- | --- | --- |
| `layers.allow`、`bannedPackages`（`inversify`）、`entity`、`publicEntry`、`cycles` | #785 の直後 | 例外の一覧に登録する。一覧に行は足さない。ファイルを移す・分けるときは、違反の合計を増やさない範囲で、同じ PR で行を付け替える |
| Entity の値の流れ（設定ファイルの試作にはまだ無い） | #785 の直後 | ファイルごとの件数を例外に登録する。消すのは #777 |
| `bannedPackages`（`composition` の `ioredis`） | #785 の直後 | 今 import している4ファイルを例外の一覧に登録する。消すのは、そのファイルを扱う課題（#771 か #768） |
| 接続の項目（設定ファイルの試作にはまだ無い） | #785 の直後 | 今の該当の67件・21ファイル（DB 53件・17ファイル、Redis 14件・7ファイル。3ファイルは両方）を例外の一覧に登録する。消すのは、その違反を消した課題（処理を `platform` へ移す #771 か #768。認可の材料の読み取りの4ファイルの DB の分は #772。`chat-rooms-http.ts` の DB の分は、`readMoved` を無くす PR） |
| ファイルの名前（設定ファイルの試作にはまだ無い） | F74 | 改名か移動を待つファイルを、例外の一覧に登録する。消すのは、そのファイルを扱う PR。対象にしないファイルは、名前を挙げて、検査から外す一覧に書く（9.7。仕分けは、上の「名前の仕分け」） |
| `codeShape.router` | F74 | 今の違反（`3aeba0cad0` で55ファイル）を例外の一覧に登録する。消すのは、自分の定義を共通ルータの一覧へ移す各機能の PR |
| `codeShape.errorIds`（`composition` の分） | F74 | 今の違反（19ファイル・34件）を例外の一覧に登録する。消すのは、各機能の PR |
| `codeShape.rateLimit` | F74 | 今の違反（13ファイル・20件）を例外の一覧に登録する。消すのは、各機能の PR |
| `codeShape.env` | F71 | 例外なしで入る。今の違反は、F70 と F71 が消す |

## 別の章に書くこと

第3章を書く中で出てきた、ほかの章の決まり。

- 第5章「認可」:
  - ロールとポリシーは、値が要る時点で初めて計算する。
  - ユーザーが見つからないときは `AuthenticationFailed` にする。
  - 判定に使う、呼び出し元以外のユーザー（所有者など）のロールやポリシーにも、同じ関数を使う。表示に使うロールは、整形の中で計算する（3.17、3.22）。同じ評価の中では、1人分の結果を使い回す（#772）。
- 第5章「入力・時刻・エラー・監査」:
  - UseCase は、判定の基準時刻を引数の `now` で受け取る。ロールを計算する関数にも、同じ値を渡す。トランザクションの中で、DB から読んだ材料で行う判定だけは、判定の時点に、時計のポートで読んだ値を渡す（5.12）。
- 第6章「接続・追跡・キュー」: 待たずに起動する処理を始める時点、失敗のログ、停止の順。
- 第5章（`modules`）: `modules` は `setTimeout` を直接呼ばず、遅らせて行う処理はポートで受け取る（clip で決めた。今 `modules` で `setTimeout` を呼ぶのは `clip/updates.ts` だけ）。
- 第4章: `http` の定義のファイル名は、`modules` のディレクトリ名で始める（`<モジュール名>-api.ts` か `<モジュール名>-<まとまり>-api.ts`）。機能に属さないファイルは対象にしない。合っていないファイルの仕分けは、第4章の作業表の 4.1。
- 第8章: `vi.mock` で `src` のファイルを指すときは、文字列ではなく `vi.mock(import('…'), …)` の形で書く。外部パッケージの差し替えは対象にしない。

## 未決のこと（第3章に関わるもの）

番号は、点検の記録と対応させるため、前の版から変えていない。A-2・A-10 は B へ、A-11・A-12 は D へ移した。

### A. 結論によって本文が変わること（規約を確定する前に決める）

2026-12-16 に、すべて決まった。

- **A-1**: （済み）ジョブの組み立ては `composition/<モジュール名>-<ジョブ名>-job.ts` に置き、登録は `queue-workers.ts` が1か所で行う（名前は 2026-12-22 に改めた）。
- **A-3**: （済み）起動の順（3.6、3.25）。ジョブキューの接続の前にある組み立ての一部を、接続の後へ動かす（F50）。定期ジョブの登録は、migration の確認の後の初期化に入れる（F68。2026-12-23 決定）。
- **A-4**: （済み）状態を持つか解放が要るものだけを資源にし、それ以外は使う側がそれぞれ組み立てる。#768 に書いた。
- **A-5**: （済み）HTTP の機能は配列だけを返す。clip のタイマーは追跡の仕組みへ移す。#771 に書き、#794 の要件に「個別に取り消せる」を足した。
- **A-6**: （済み）Role・`account-email`・`note` の組み立てを、それぞれ `<機能>-http.ts` の1ファイルにまとめる。3.2 に例外は設けない。#771 に書いた。
- **A-7**: （済み）「機能」は `modules` のディレクトリを指し、組み立てのファイル名はディレクトリ名で始める。#768 に書いた。
- **A-8**: （済み）呼び出し元の行を読み、ロールの評価まで行う関数を `platform/database` に1つ置き、`composition` はそれをポートに渡すだけにする（3.22）。
- **A-9**: （済み）共有の部品も `RuntimeResources` に載せ、各機能は資源と同じ引数から名前で受け取る。#768 に書いた。
- **A-13**: （済み）トランザクションの中だけ、その接続で DB から読む。ほかは、キャッシュを通して読む（3.23。2026-12-22 決定。サーバーの設定、基本ポリシー、root のユーザーも同じ）。切り替えは #789（各機能の PR）。
- **A-14**: （済み）起動時の初期化は、定期ジョブの登録も含めて、migration の確認の後に呼ぶ1つの関数にまとめる（3.25。2026-12-23 決定）。
- **A-15**: （済み）Redis も DB と同じ扱いにする。`composition` はコマンドを呼ばず、`ioredis` も import しない。#771 に書いた。

### B. 方針は決まっていて、方法か担当が決まっていないこと

- **B-1**: （済み）追跡の仕組み（3.24）を作る作業は、#794 として起票した。
- **B-2**: （済み）差し替えの反映し忘れは、すべての鍵を差し替えて結果を確かめる unit テストで検出し、鍵の網羅を型で強制する。#768 に書いた。
- **B-3**: （済み）接続の型は、`typeorm` の型を `platform/database` から別名で公開したものにする。置くのは #778 の最初の検査を入れる作業。接続の項目の参照は、同じ検査が、型を見て禁止する（Redis も同じ）。メソッドを削った型は採らない（`platform` の関数が引数に取る129ファイル・163か所に渡せない）。検査で見つからない書き方（自分で宣言した型や `any` で受け直す形と、Redis の接続が `EventEmitter` から受け継いだ項目の参照）は、レビューで見る。
- **B-4**: （済み）資源を使う側は `Pick<RuntimeResources, …>` で受け取り、作る側は `RuntimeResources` を import せずに個別の引数で受け取る。#768 に書いた。
- **B-5**（前の A-10）: （済み）`uploadLimitBytes` に `0`（22行・20ファイル）や `Infinity`（10行・9ファイル）を渡している箇所は、どれも `maxFileSizeMb` を使っていない。設定値に揃えても結果は変わらない。#772 に書いた。実装のときに、行が増えていないかだけ見直す。
- **B-6**: （済み）`composition` の認可の材料の組み立てのつなぎ替えは、関数を作る課題が行う。関数は1つになったので（2026-12-22）、#772 が行う。#771 は触らない。
- **B-13**: （済み）状態か解放が要るものは、HTTP だけで使う場合も資源にする。例外にしていたキュー管理の接続も、資源の組の接続を使う（2026-12-23 に改めた）。
- **B-7**: （済み）読み取りの関数を1つにしたので、つなぎ間違いの検出は要らなくなった（2026-12-22。3.22、5.9）。
- **B-8**: （済み）待たずに起動するポートの `platform` の側の実装は、使う側の課題が作る。監査のポートは #775、それ以外は、その `Set` を消す課題（`composition` は #771・#768、`modules` の4ファイルは #775、`platform` の置き換えは #776）。#794 は仕組みだけを作る。#794・#775・#771 に書いた（2026-12-20）。
- **B-10**: （済み）`ioredis` の禁止は最初の検査に入れ、ファイル名の決まりは、機能の PR の前に、今の違反を例外の一覧に登録して足す（F74）。#778 と #792 に書いた。
- **B-12**: （済み）DB を触る処理は `platform/database`、Redis だけを使う処理は `platform` の直下に置く（6.11）。今の分け方を決まりにした。#771 に書いた（2026-12-17）。
- **B-11**: （済み）`http` の定義のファイル名も `modules` のディレクトリ名で始める。結線との1対1は求めない。#771・#778・#792 に書いた。
- **B-9**: （済み）課題の間の途中の形。順は決めず、先に終わった側は、相手の分を今の形のまま残してよい。新しい仕組みは足さない。連鎖のある部品は、同じ PR でまとめて追跡へ移す。上の「課題の順序」に書いた。#766 と #794 にも書いた（2026-12-20）。同じ日の点検を受けて、終了の順を決め直した: 資源の解放は「起動元を止める → 追跡を待つ → 解放する」の順にする。6.12・6.14 と、#775・#776・#794 に書いた。

### C. 今の方針を、後で見直すと決まっていること

- **C-1**: （済み）ロールの材料は、トランザクションの中を除いて、キャッシュを通して読む（3.23。2026-12-22 決定）。`drive/files/update` は、モデレーターかを1回だけ判定する（5.9。2026-12-23 決定）。作業は、全体の進め方の drive の段階2。
- **C-2**: （済み）`RuntimeResources` は、1つの型のまま残す。受け取る側が `Pick` で狭める（3.11、3.13。2026-12-22 決定）。
- **C-3**: HTTP と worker で作る資源を分けるか（3.14）。#195 の後に見直す（[後で判断すること](deferred.md)）。キュー管理の接続は、2026-12-23 に決めた（3.3）。
- **C-4**: （済み）レート制限は、定義の `limit` に書き、認可の窓口と共通ルータが消費する（4.7、5.6、5.8。2026-12-22 決定）。

### D. 決定は済んでいて、Issue の文言が食い違っているもの

- **D-1**（前の A-11）: （済み）`create-runtime.ts` の役割（3.6）。束ねるだけにする。定期ジョブの登録は呼ばない（2026-12-23 決定）。
- **D-2**（前の A-12）: 定期ジョブの BullMQ の呼び出し（3.26）。#768 は「`platform/job-queue` に置いたまま」と書くが、今は `connect-resources.ts` が直接呼んでいる。本文は「`platform/job-queue` の関数に置く」と書いた。作業としては「移す」になる。
- **D-3**: （済み）「リファクタの間、新しい機能の実装は止める」という前提を、#766 の「進め方」に書いた。#778 と #792 の、機能が足され続ける前提の説明には、追記を付けた。
