# User list 参照と favorite — #309

固定本家 `misskey-dev/misskey@8e07cf085adf7009583d234a208e30436f020e26`、fork基点 `2f1097b581`。通常の `POST users/lists/show`・`list`・`favorite`・`unfavorite` を追加する。既存 create/update/delete の[先行比較](../user-lists/README.md)は履歴として維持する。`UserListFavorite.ts` だけを既存 manifest へ追加して機械同期し、既存 UserList と全 migration は再実装・改変しない。

show は forPublic:false なら認証者の所有リストだけ、guest または forPublic:true なら公開リストだけを返す。likedCount/isLiked は forPublic:true のときだけ付与し、guest の isLiked は false。list は userId 未指定なら本人の全リスト、明示指定なら本人を指定しても公開分だけを返す。guest の未指定、未知 user、remote user は本家の固有エラーになる。参照 API は optional token の read:account を判定するが、凍結状態を拒否しない。

favorite/unfavorite は資格→凍結→write:account→入力の順に判定する。移行済アカウントと自身の公開リストも許容し、非公開・未知リストを拒否する。本家どおり解除不存在も `ALREADY_FAVORITED`（別UUID）を返す。非公開へ変更しても既存 favorite は残り、その間の解除は拒否される。リスト削除で favorite が cascade 削除される。新しい transaction や競合時の独自再試行は追加しない。

## 比較と実測

`source-probe.mjs` は固定 Git object の4 endpoint callback/meta/schema と `UserListEntityService.pack` を実行し、48ケースの結果・favorite保存状態を `observations.json` に記録する。Repository・ID時刻は明示 double、認証は callback へ指定actor/nullを渡す境界であり、本家 full HTTP/Nest/PG の実測ではない。blob/SHA256 と corpus hash を保存する。単体48件は同じ入力・期待値を新moduleへ直接適用する。

新実装の通常 listening HTTP/実PG52件で同48入力、optional scope・凍結/移行済、公開変更後保持・削除cascade、テーブル障害500、全 migration履歴・schema差分0を確認する。近傍 create/update/delete25件も再実行し合計77件PASS。composition/importを含む単体101件PASS。最初の実PG試行では nullable host 列だけの select により local User が未取得となる6失敗を検出し、id+host の取得へ修正した。修正後の77件は0失敗。最初の単体では新entity数と公開APIの資格期待を調整し、修正後101件は0失敗。

`current-evidence.json` は有限の測定入力と実行ログのhashを保持する。source48・単体101・実HTTP/PG77・同期5・近傍契約19、build/typecheck・inventory・shippingはPASS。広域root契約は別の実行として扱い、この記録へ成功件数を足さない。

Node26.13.1 / pnpm12.9.1、独立clone `/tmp/tiramiss-lists-309-dec8` と専用 Compose project `tira-list309-dec8`、PG62432/Redis62379を使用する。

```sh
pnpm install --frozen-lockfile --filter backend-next...
pnpm --filter backend-upstream sync:check
pnpm --filter backend-upstream test
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
node docs/superpowers/compatibility/user-list-browse/source-probe.mjs --check
pnpm --filter backend-next test test/unit/user-list-browse.test.ts test/unit/user-lists.test.ts test/unit/composition/http-app.test.ts test/package-imports.test.ts
BACKEND_NEXT_TEST_DB_PORT=62432 BACKEND_NEXT_TEST_REDIS_PORT=62379 pnpm --filter backend-next test:integration test/integration/user-list-browse.test.ts test/integration/user-lists.test.ts
node scripts/backend-contract-inventory.mjs --check
node --test scripts/*contract*.test.mjs
node scripts/check-shipping.mjs --base 2f1097b581
```

固定元更新batchではなく既存固定機能の初回移植で、本家SHAやcarry台帳は更新しない。ID乱数だけ保存結果で正規化する。HTTP診断内部文言・read replica遅延・本家full server・並行favoriteの勝者は測定していない。実PGで既存の並行query非推奨警告が出る。旧backend API定義は変更しないため misskey-js 生成は対象外。schema/migration検査は新packageで実施する。

#309の7管理/参照/favorite APIは揃うが、membership変更・公開複製/proxy followは#312、TLとpackMembershipsManyは別sliceに残る。collections能力・親#187/#114全体を完了としない。predecessor は本sliceの正確な変更だけを逆投影して既存証跡を保持し、過去の測定結果を昇格・改変しない。

CHANGELOG候補: backend-nextでユーザーリストの公開参照とお気に入り登録・解除を通常APIから利用可能にする。

## 独立レビュー後の追加検証 R3（2026-12-08）

runtime `40e03069b79af61d075404e338fac50b8e2e1750` の業務処理は維持し、同じ通常HTTPとPGでINSERT/DELETEだけをtriggerで拒否する2件を追加した。事前のshow読取成功・HTTP500・行保持を検証し、近傍HTTP/PG79件（新54＋先行25）とtypecheckがPASS。最初のtable rename試験は読取失敗の証跡として保持する。workflowのpush/pull_request両方へ比較資料のpathを追加し、YAML読込で両filterを確認した。過去の77件のreceipt/logは`previous-evidence-e249.json`と旧logにそのまま保持し、current-evidenceは79件の新測定へ更新する。review-predecessorはこのtest/CI差分だけを正確に逆投影する。

## Webレビューの同時favorite指摘と限定比較 R4（2026-12-08）

固定本家favoriteは公開存在確認→既存favorite確認→Repository.insertで、一意制約違反の変換・transactionはない。直列の重複は`ALREADY_FAVORITED`だが、2要求が両方未登録を観測した後の競合はDB例外になる。Webレビューの400への変換提案は本家との差異を新設するため採用しない。

`user-list-favorite-source.ts`は固定Git blobのhashを既存observations manifestで照合し、同じliteral callbackを実TypeORM Repository/PGへ接続する。advisory lockをBEFORE INSERT triggerで待ち、両要求が存在確認を通過してINSERTへ到達したことをpg_locksの2待機で確認してから解放する。本家callbackは成功1＋未処理23505、新実装の通常listening HTTPは204＋500となり、どちらも保存は1行だった。IDだけdoubleで、本家full HTTP/Nestではない。誰が勝つかや任意の実時間レースを一般化する測定ではない。

近傍HTTP/PG81件（新56＋先行25）とtypecheckがPASS。旧R3の79件receiptは`previous-evidence-811.json`と旧logに保持し、current-evidenceは81件へ更新した。R1–R3の「並行favorite未測定」は履歴として保持し、この2つの強制競合の結果だけを追加する。業務runtime `40e03069b79af61d075404e338fac50b8e2e1750`、本家SHAとAPI挙動は変更していない。
