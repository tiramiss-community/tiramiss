# Gallery投稿 CRUD #425

固定本家 `8e07cf085adf7009583d234a208e30436f020e26`、fork基点 `eb980186164e61f0319d87ecb913a495656f3565`、実装 `bdea357e4d816db41058d3d209c3faaad60e2302`。親 #191 / 全体 #114。先行するファイル照会 #279 は CLOSED、既存 Drive 表示関数と UserLite reader を再利用する。GalleryPost / GalleryLike は固定 manifest の機械同期（共通同期コミット `0e6f017004e799447514e3a33d94b79e6797f4ba`）から取得する。共通コミットに含む Clip 3 Entity は並行する #461 の入力であり、本sliceの Clip 実装を意味しない。

通常入口へ `gallery/posts/create`・`update`・`delete`・`show` を登録した。UseCase は認証・scope・suspension・moved-account・Role と保存判断を持ち、DB adapter は TypeORM から plain facts を渡す。表示材料の取得後はDBへアクセスせず変換する。独自 migration・永続ジョブ・再試行・トランザクション保証は追加しない。

作成・更新は本人が所有する添付だけを入力順で採用する。無効・他人の添付を混ぜても有効なものがあれば保存し、すべて無効なら固定本家どおり500で保存しない。添付は1–32件・重複なし、titleは空文字不可。title256 / description2048のDB制約を利用する。更新で省略したフィールドは維持するが、isSensitiveの既定falseは毎回適用する。固定本家は `(id, userId)` でUPDATEした後 `id` だけでrefetchするため、他人の更新は変更せず元の投稿を200で返す。存在しない更新は500になる。この挙動を独自のACCESS_DENIEDへ置き換えない。

showは匿名でも利用でき、元のfileIdsを維持しながら実在するfilesだけを入力順で返す。添付は一般向け表示（requestIp・自己用URL・詳細folder等を含めない）で、packNullableと同じくfile.userIdは保持する。空tagsと匿名isLikedは省略し、認証済みは現在のGalleryLikeを読む。create/updateも本人のisLikedを含む。削除は本人または現在のmoderatorが実行でき、移行済み本人の削除も許可する。他人の削除時だけ、削除後の作者照会と非待機 `deleteGalleryPost` 監査を行う。監査失敗は診断し、HTTP終了時に開始済み処理を待つ既存compositionの扱いを使う。確定済み削除を巻き戻したり再試行したりしない。

## 比較・実測

`test/fixtures/gallery/` は4 endpointとGalleryPostEntityServiceの固定ソース全文・SHA256。`test/unit/gallery/source.test.ts` はASTで実際のcallback / paramDef / packを抽出実行し、同じ14入力を新UseCaseと比較する。作成・部分更新・本人/他人/moderator・欠損・匿名/認証/likedの結果、保存行、エラー、監査snapshotを比較する。Repository / UserLite / Drive / Role / ID / 時計は明示したdouble。本家full Nest HTTP / PostgreSQL、UserLite・Drive packer全体、cache鮮度を比較したとは扱わない。

初回の新実装は実listening HTTP・PG18・Redis8・native/access tokenで10テストを実行した（後述レビューで不足を補完）。添付所有権・入力順・欠損・public Drive表示、viewer like、更新既定値と他者無変更、入力不正、scope/凍結/移行の順、削除監査とlike CASCADE、保存制約失敗・保存後refetch失敗・削除拒否・監査拒否後の状態、productionのcreate20/update300の独立した1時間枠・guest/user分離・429/Retry-After、migration履歴・schema差分を確認した。作成直後の行は本家miRepository.insertOneと同じ通常Repositoryでrefetchする。作成/show/update読取と表示材料にreplica同期保証は追加しない。replicationが有効な場合の遅延・物理standbyは本sliceでは実測していない。

Node v26.13.1 / pnpm12.9.1、専用Compose `tira-dec9-gallery`、PG56435 / Redis57435。共有misskey-infraには接続しない。ビルド・型検査・近傍単体（Gallery20 + Flash45 = 65）・結合10・shippingはPASS。`logs/` は当該実行の出力。初回はread-only pnpm engine lock、未buildのReversi型、scope用16文字tokenがnativeとして解釈されるfixture、lint書式で失敗した。独立pnpm12.9.1・依存順build・fixture修正後の成功を記録した。PG warningと意図した500/監査失敗の診断はテストの障害注入に伴う。

```sh
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/gallery test/unit/flash
BACKEND_NEXT_TEST_DB_PORT=56435 BACKEND_NEXT_TEST_REDIS_PORT=57435 pnpm --filter backend-next test:integration test/integration/gallery.test.ts
node scripts/check-shipping.mjs --base eb98018616
```

一覧・like更新は #426、packMany・他の呼出経路を含む横断比較は #427 に残る。GalleryLikeのreadとcascadeは実装するが、GalleryLike packer/更新・クライアント・Drive upload・本番切替は対象外。#191/#114全体を完了とはしない。対応表のGalleryPost packerは単体packのpartialを維持する。

CHANGELOG候補: backend-nextにギャラリー投稿の作成・更新・削除・表示を追加。

## 終了処理の独立レビュー修正

この段階では監査のidle待機を他のdrainと同じPromise.allへ入れ、他領域のdrainとIP logger closeを同時に開始する修正を行った。初回コードbdeaの直列待機を修正した。変更後のGallery/Flash/composition単体92件、実HTTP/PG/Redis10件、型検査の再実行は `logs/drain-*.log`。旧ログは初回測定として保持する。共有入力のpredecessorはこの変更を含む現在値へ更新する。

## 独立レビュー: Drive packerと保存後の読取

初回のDrive doubleはidだけを返しており、GalleryPostEntityServiceが呼ぶpackManyByIds→packManyByIdsMap→packMany→packNullableのuserIdを検証していなかった。本家はnullable経路でfile.userIdを保持する。新adapterをnullable表示へ合わせ、固定DriveFileEntityServiceの全文・hashと上記4メソッド・getPublicProperties/getPublicUrl/getThumbnailUrlのliteral実行を追加した。ローカルPNGのmime判定、Repository、ID時刻は明示したdoubleで、remote/proxy/動画・Drive全体の比較へ広げない。create/update/showの実HTTP応答のfiles全体をこのsource chainと比較する。修正前はuserIdの差で2テストが失敗した（review-drive-red.log）。

保存直後にprimaryでrefetchしていた初回コードも、固定本家insertOneの通常Repository読取へ戻した。従来の「packing failure」テスト名は実際にはsaved-row refetch失敗だったため訂正した。新たに実DBへ保存した後のlike material読取へ失敗を注入し、create/updateが500でも保存済み変更を保持することを確認する。初回ログは履歴として保持し、これらの修正後の結果はlogs/review-*.logへ記録する。

## 最終: 複数のHTTP終了処理の登録

並行PRのWebレビューを受け、共通helperをc03369b6daで複数登録へ対応した。Galleryのidleは既存Promise.allに足さず、同じappへ独立登録する。全登録callbackを開始し、全件のsettleを待った後に失敗を伝える。通常galleryの監査成功・監査失敗後のdrainを含む単体92件・実HTTP/PG/Redis12件、型検査の再実行はlogs/registration-*.log。共通helperの過去入力はgallery-clip-entities/http-drain-predecessor.jsonで維持する。
