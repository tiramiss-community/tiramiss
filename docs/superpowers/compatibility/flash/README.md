# Play CRUD #423

固定本家 `8e07cf085adf7009583d234a208e30436f020e26`、実装基点 `9cd6d27404`。親 #191 / 全体 #114。通常 HTTP の `flash/create`・`update`・`delete`・`show` を共通認証 gate、Role、UserLite、監査へ接続した。Flash / FlashLike は manifest から機械同期した。旧 backend・適用済み migration は変更しない。

作成は title / summary / script / permissions を必須とし、visibility は既定 public。DB の文字数制約をそのまま使い、独自の入力上限を追加しない。更新は本人限定で、渡された既知フィールドだけを更新する。moderator も他者を更新できない。削除は本人または現在の moderator が実行でき、移行済みアカウントも削除できる。本人削除では監査を書かず、他者削除は物理削除後に作者の username を取得して `deleteFlash` を非待機で開始する。失敗した保存・削除の巻戻しや自動再試行は追加しない。

show は visibility を表示し、private にも本家にない閲覧拒否を追加しない。匿名と create 応答では isLiked を省略し、認証済み show は FlashLike を読む。permissions は保存・更新するが、固定 packer と同じく表示応答へ含めない。Drive 添付、Play クライアント、一覧・検索・like 更新は対象外で #424 に残る。packer の packMany と UserLite 全体、本家 full Nest HTTP の一致は主張しない。親 #191 / #114 の完成を意味しない。

## 比較と実行範囲

`source-probe.mjs` は固定 Git object から 4 endpoint の callback / meta / schema、`FlashEntityService.pack` と `ModerationLogService.log` の本体を抽出して実行する。37 ケースの CRUD 入力、保存行、応答、エラー、監査と CustomEmojiService の2ケースを `observations.json` に残し、業務 module のテストが同じ corpus を消費する。Repository / UserLite / Role / ID / 時計は明示した double であり、本家 PostgreSQL や full HTTP サーバーの実行ではない。source manifest と corpus hash を root contract test が検証する。

新実装は通常 listening HTTP・実 PG・Redis と実トークンで検証する。本人・他者・moderator、空文字・未知フィールド・部分更新・不正入力・未知 Flash、private / public、匿名 / 認証済み / liked、認証・scope・凍結・移行済みの優先順位を比較する。DB の title256 / summary1024 / script65536 の境界、保存失敗、削除拒否、監査拒否、削除後作者消失、作成後の表示失敗、like 読取失敗、FK / unique / CASCADE、migration 履歴と schema 差分も確認する。production の create10 / update300 の独立した 1 時間枠と 429 / Retry-After を実 Redis で測る。

本家が await しない監査失敗は、新実装では診断し、通常 HTTP 終了時に開始済み処理を待つ。成功した削除をエラーや再実行対象へ変えないという境界は維持する。この診断・drain は既存の監査 composition と同じ運用上の差異で、強い配送保証や新しい永続ジョブを追加しない。UserLite は実装側で既存 reader を利用し、source 比較では identity / viewer と既存作者の host-qualified / 空URL絵文字だけを扱う。ASCII の絵文字ホストを明示的な UtilityService double で解決し、本家 cache の鮮度は比較しない。DB 内部例外の文字列やランダムな診断 UUID の完全一致は比較しない。

## 再実行

Node v26.13.1 / pnpm 12.9.1、独立 node_modules、専用 Compose `tira-flash-423`、PG25423 / Redis26423 を使用した。共有 `misskey-infra` は使わない。

```sh
pnpm install --offline --frozen-lockfile --filter backend-next...
BACKEND_NEXT_TEST_DB_PORT=25423 BACKEND_NEXT_TEST_REDIS_PORT=26423 docker compose -p tira-flash-423 -f packages/backend-next/compose.test.yml up -d --wait postgres redis
pnpm --filter backend-upstream sync:check
pnpm --filter backend-upstream test
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test
BACKEND_NEXT_TEST_DB_PORT=25423 BACKEND_NEXT_TEST_REDIS_PORT=26423 pnpm --filter backend-next test:integration test/integration/flash.test.ts test/integration/page-read.test.ts test/integration/migrations.test.ts
node docs/superpowers/compatibility/flash/source-probe.mjs --check
node --test scripts/flash-contract.test.mjs
node scripts/backend-contract-inventory.mjs --check
node scripts/check-shipping.mjs --base 9cd6d27404
```

実測入力と成功ログは `verification.json` と `logs/` を参照する。初回の不足 Role timestamp fixture、旧 Entity 件数48の期待値と lint 書式の失敗を修正し、成功した再実行を別に記録する。既存 receipt は書き換えず、共有 7 入力の exact hash と有限 patch だけを `shared-component.json` に追加し、未記録の byte drift は拒否する。

CHANGELOG 候補: backend-next に Play の作成・更新・削除・表示を追加。

## R2: 独立レビュー後の入口・保存後読取・時刻

R1 の実測 receipt・corpus・observations・probe・README・共有差分・成功ログを `archive/r1/` に byte 単位で保持した。元の実行可能な配置は immutable `c097f8888a` を参照する。相対パスを持つ旧 probe の archive コピーは履歴保存用である。R1 の結果を新しいコードの測定へ付け替えない。

R2 では固定 `ApiCallService.call` の rate / credential ブロック、`getIpHash`、`miRepository.insertOne` も実行する。CRUD は37ケース、絵文字2、IP hash7、guest quota4、時刻3の有限な観測を残す。Repository の insert→findOneOrFail を独立させ、保存済み行のトリガー補正と再読取失敗時の保存保持も比較する。

Flash create / update だけが共通 gate の optional guest quota に opt in する。認証失敗は quota より先、匿名の IP quota は credential required より先。`enableIpRateLimit` の未指定は本家どおり有効、false で無効、production 以外は既存 limiter が消費しない。既存の trusted proxy 解決を共用し、認証済み actor は IP と分離した user 枠を使う。IP は固定本家と同じ `ip-cidr@4.0.2` で IPv4 全体 / IPv6 の64bit prefix を hash 化する。旧 backend の既存 lock snapshot を利用し、依存バージョンは更新しない。既存 endpoint の guest 制限へ一括適用しない。

作成は gate 後、更新は Flash 読取・所有者確認後、監査 ID は削除・作者 username 読取後に `now()` を採る。業務 module の時計は明示した port で渡す。実 PG の認可用 Meta / Flash 読取を lock し、解放後の時刻を保存すること、削除 trigger の遅延後に監査時刻を記録することを確認する。DB trigger で補正された title / likedCount / visibility を作成応答へ返し、再取得できない場合は500でも保存を巻き戻さない。


## PR #667 review: 保存直後の primary 読取と probe 検証

`createFlashStore` は通常読取の manager と DataSource を明示して組み立て、insert 直後の saved row の取得だけを既存 `readFromPrimary` へ通す。招待の同型の insert→find も同じ扱いにする。read-only physical standby の WAL 再生を停止した専用試験で、両方とも primary に保存・DB trigger で補正された行を返し、通常の find は未反映の standby を読み null になることを確認する。primary の pool size 1 でも次の SQL を実行でき、SELECT のために接続や transaction を保持しない。load や一覧を含む他の読取へ primary 保証を拡張しない。本家の `miRepository.insertOne` は通常 Repository の再取得なので、ここは新実装の Note と同じ、直後に書いた行だけを取得するための明示的な差異である。

guest probe は各呼出しについて成功を `OK`、既知の `ApiError` を code として必ず1件記録し、TypeError / ReferenceError などは期待値に保存せず検証を失敗させる。既存の匿名 corpus はすべて ApiError となるため、37 CRUD / 4 guest を含む既存 observations の bytes は不変。保存後読取・probe 修正の実測は `review-corrections.json` を参照する。旧 receipt は保持し、変更箇所の有限な差分だけを `review-component.json` に記録する。

削除後の作者取得失敗は [UF-026](../../../backend-next/upstream-findings/packages/backend/src/server/api/endpoints/flash/delete.md) に記録した。`delete-fail-owner` の既存比較を維持し、削除済みのまま500・監査なしとなる境界を変更しない。
