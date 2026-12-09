# Channel 管理・詳細・favorite（#502）

固定本家 `misskey-dev/misskey@8e07cf085adf7009583d234a208e30436f020e26` と、develop 基点 `e90b6455e470f1dcbc750f9f6e5df8ca1d377752` から実装した限定範囲を比較する。対象は通常 HTTP の `channels/create`、`update`、`show`、`favorite`、`unfavorite` と、ChannelFavorite の機械同期・保存・削除、単一 Channel の描画である。親 #187 / #114 全体は未完了。

## 契約と比較の範囲

- 作成は `write:channels`、停止・移行済み拒否、`canCreateChannel` と administrator/root の例外、本番の一時間10回制限を使う。名前・説明・banner・color・sensitive・Renote 設定と DB の既定値を保存する。
- 更新は作成者または現在の moderator に許可し、移行済みでも許可する。banner の所有者は更新する本人で確認するため、moderator でも他人の banner は指定できない。省略を保持し、nullable boolean は boolean のときだけ変更する。本家の `bannerId: null` は banner を消さない挙動も保持する。
- show はゲスト公開。閲覧者がいる場合だけ following/favorite/muting と互換用 `hasUnreadNote: false` を含める。期限切れ mute も保存行があれば true。詳細の pinned Notes は存在する行を重複排除して指定順に並べ、既存 Note の読取・可視性・描画契約へ接続する。
- favorite の再操作は本家と同じ一意制約違反による内部エラー。unfavorite の再操作は成功する。各操作の不存在エラー ID を保持する。counter・通知・stream は本家の当該5 endpoint にないため追加しない。
- 本家の pack は詳細を返さない場合も pinned Note 行を読む。更新後の読取失敗で HTTP が失敗しても保存は残り、更新中の channel 削除は内部エラーになる。DB 操作をまとめ直したり自動再試行したりしない。

`source-probe.mjs` は Git オブジェクトから本家5 endpoint の literal handler / paramDef / meta と `ChannelEntityService.pack` を抽出・実行する。入力は `corpus.json`、観測は `observations.json`、ソース blob と SHA-256 は `source-manifest.json`。36 入力で結果・業務エラー・保存行・favorite 行を比較する。repository、Role、Drive URL、Note pack、ID は明示した doubles であり、本家 full server / PostgreSQL の実行ではない。Note pack double は ID のみを返すので、ここで Note 全フィールドの新旧一致を再証明したとは扱わない。

## 実測

Node.js 24.17.0、pnpm 12.9.1、専用 Compose `backend-next-502`（PG `55202` / Redis `56202`）を使用。依存は同じ lockfile を持つ分離済み clone から実体コピーし、共有 `node_modules` への symlink は使用しない。最初の system Node 26 実行はコピーした re2 の ABI 不一致で suite 起動に失敗したため、Node 24 へ固定して再実行した。fixture の token 長・Drive 必須列・正規化順の修正前の失敗は成功件数へ含めない。

- `pnpm --filter backend-next test test/unit/channel/management.test.ts`: **36 PASS**。本家の36入力について結果・保存を照合。通常 composition の route 一覧・ゲスト拒否・公開 show を更新後、同じ unit36 と composition27 を合わせて **63 PASS**。同期 Entity の package-import 検証も ChannelFavorite の表・一意制約・CASCADE と62 Entity を確認して **1 PASS**。
- `pnpm --filter backend-next test:integration test/integration/channel-management.test.ts`: **42 PASS**。通常 composition と listening HTTP、実 token、PG、Redis を使い、34 corpus ケースと認証/scope・停止/移行・閲覧者分離・既存 follow/mute・cascade・migration/schema・保存後失敗・更新中削除・Role・本番 quota を検証。失敗注入の2 corpus ケースは単体で検証し、HTTP の件数には含めない。
- `node --test scripts/channel-management-contract.test.mjs`: **11 PASS**。本家 literal source 観測の再現と、今回変更した10共有入力の厳密な predecessor 復元・未知改変拒否。
- `pnpm --filter backend-upstream sync:check` / `test`（**5 PASS**）、`pnpm --filter backend-next... build` / `typecheck`、shipping の変更8ファイル lint・SPDX・locale safety は **PASS**。package 全体の `pnpm --filter backend-next... lint` も **PASS**。旧 backend の API 定義を変更しないため misskey-js 再生成は対象外。

Role fixture の TypeORM JSON 型修正（insert → save）後は型検査と該当 Role テストを再実行し **1 PASS / 41 件は名前による選択対象外**。先行する全42件の実測とは分ける。`shared-predecessor.json` と `scripts/compatibility-inputs/channel-management.json` は、この変更の10共有入力を develop 基点の厳密なバイト列へ戻す既存方式の差分記録であり、過去の測定を現在の測定へ置き換えない。

再現には Node と pnpm を上記版に固定し、README の専用依存起動手順に従う。並行時は `BACKEND_NEXT_TEST_DB_PORT` / `BACKEND_NEXT_TEST_REDIS_PORT` を指定する。本家オブジェクトがある clone で source probe を実行し、`--check` を付けると記録済み観測と比較する。テストは通常 CI の unit / integration / `scripts/*-contract*.test.mjs` から検出される。

## 後続の責任

channel / clip stream #462 は既に実装・マージ済みで、この PR は既存の投稿・stream 経路を変更しない。#504 の mute create/delete・共有 cache writer・期限解除の狭い保存操作は PR #715 でマージ済み。残る mute 一覧は #504、5分 scheduler / 通常 worker からの期限解除は #513 が所有する。follow の変更・購読一覧 #503、検索・所有・favorite・注目の一覧と `packMany` #505、TL・利用者 featured #506 は別作業として残る。ChannelEntityService 全体や Note pack 全体、本家 full HTTP/PG、replica 遅延環境、親 #187 / #114 の完成はこの比較から主張しない。既存の Note 描画上限などの承認済み差異も変更しない。

## Hosted review: create 専用ポリシーの評価

[CodeRabbit の指摘](https://github.com/tiramiss-community/tiramiss/pull/725#discussion_r4851351757)を、保存済み Role の `uploadableFileTypes.value: null` を使う実 PG / HTTP テストで再現した。修正前は update が500になり、指摘の対象3操作には不要な全ポリシーの評価が行われていた。固定本家の ApiCallService は channels/create の quota / requiredRolePolicy だけで全ポリシーを取得し、update は入力・Channel 取得後の `isModerator`、favorite / unfavorite はロールの全ポリシーを必要としない。

実装 `b3be3aafe5f4a48ac929c00a49c601d7b319f4ed` は作成ポリシーと権限を getter で遅延し、同一要求の作成ポリシーだけ memoize する。update の moderator 判定は存在確認後、favorite / unfavorite はその判定を行わない。停止は moderator / 作成権限評価より前に拒否し、create の quota は本家の production と同じく停止判定より前に保つ。修正後は単体 channel38 + composition27 + package import1 の **66 PASS**、全 channel 実 HTTP / PG / Redis **43 PASS**、build / typecheck / shipping が **PASS**。新しい実 DB 回帰では対象3操作が成功し、create は全ポリシーを引き続き評価し、停止済みの対象3操作は403になる。

修正前の `4f6a1e4d5b3e8b452df144c706d043a7aae52721` を固定したコピーの全 unit **7821 PASS / 1 optional skip**、全 package lint、影響する過去証跡の契約 **50 PASS** は、その snapshot の測定として保持する。今回の修正後の全体成功へ付け替えない。修正差分は独立レビュー済み。
