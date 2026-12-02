# Favorite一覧 (#487)

固定本家 `8e07cf085adf7009583d234a208e30436f020e26` の `i/favorites` と `NoteFavoriteEntityService` を対象にする。本人のfavorite IDをexclusive cursorでページングし、作成日時もfavorite IDから復元する。limitは既定10、1–100。IDカーソルが一つでもあれば日時カーソルを使わない。since単独は昇順、その他は降順。

読取りUseCaseが本人認証・現在の凍結・`read:favorites`・入力を検査し、TypeORM adapterは取得済みのfavorite/Noteと共通Note readerを渡す。変換はNoteの材料を取得した後に行う。Noteごとの本家packに合わせviewerを渡し、不可視Noteをhiddenとして残す。削除Noteは既存FK CASCADEでfavoriteも消える。更新APIは#481の実装を使い、この変更で増やさない。

実装案は既存のpersonal-state HTTP compositionへの登録と、独立した一覧UseCase/reader。通常HTTP rootの登録を増やす案より既存の機能境界に収まるため前者を採った。取得後のNote材料と純粋変換は既存Note公開契約を使う。

固定source probeはendpoint callback、QueryServiceのページング、NoteFavorite pack/packManyを抽出する。sourceのPG選択とfavorite wrapperを新実装の通常listening HTTP/PGへ比較する。Note本体のpackは明示的なprojection doubleであり、本家full HTTP/server・全Note packの新規比較を主張しない。Note描画は既存render-noteの比較テストと今回のviewer-aware integrationで検証する。既存D7の64階層/256 Note上限、Meta/cache等の既知差異を引き継ぐ。

## 検証結果

実装 `1065d7af66`、専用Compose `tiramiss-b487`（PG55487 / Redis56487 / Meili57787）で実行した。既存の共有環境は使用していない。

| 検証 | 結果 |
| --- | --- |
| backend-next依存順 build / typecheck | PASS |
| render-note・pagination・personal-state・HTTP composition unit | 65 PASS |
| favorites一覧・既存personal-state listening HTTP/PG/Redis | 39 PASS（一覧6件、うち固定source実PGの11入力を含む） |
| 固定source cursor / wrapper | 9 / 2観測 PASS |
| inventory再生成 / check | PASS |
| 変更ファイルlint / SPDX / locale | PASS |

本人だけを宛先に持つ指定公開Noteの本文と、宛先に含まれないNoteのhiddenをそれぞれ確認する。100 favoritesそれぞれに独立したreply/renoteを持つ300 Noteも200応答で返す。既存D7の取得保護は各favoriteの参照グラフへ適用し、ページ全体へ一律256 Noteの上限を追加しない。

`current-evidence.json`は今回の実測とログhashを保持する。`predecessor.json`と`scripts/compatibility-inputs/favorites-list.json`は変更した共有入力の正確な旧バイトだけを復元し、過去receiptの実測値は更新しない。親#184/#114、他reaction/投票、state公開#482の完成を主張しない。

Sibling PRとの合成検証後、台帳4ファイルの一括hash投影を外した。台帳は対象行とgeneratorで検証し、正確な旧バイトの復元はcompositionとroute期待値の2入力だけに限定する。修正後の近傍contract45件・shippingがPASS。初回49件の実測は履歴として保持する。
