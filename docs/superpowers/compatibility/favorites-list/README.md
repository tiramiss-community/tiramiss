# Favorite一覧 (#487)

固定本家 `8e07cf085adf7009583d234a208e30436f020e26` の `i/favorites` と `NoteFavoriteEntityService` を対象にする。本人のfavorite IDをexclusive cursorでページングし、作成日時もfavorite IDから復元する。limitは既定10、1–100。IDカーソルが一つでもあれば日時カーソルを使わない。since単独は昇順、その他は降順。

読取りUseCaseが本人認証・現在の凍結・`read:favorites`・入力を検査し、TypeORM adapterは取得済みのfavorite/Noteと共通Note readerを渡す。変換はNoteの材料を取得した後に行う。Noteごとの本家packに合わせviewerを渡し、不可視Noteをhiddenとして残す。削除Noteは既存FK CASCADEでfavoriteも消える。更新APIは#481の実装を使い、この変更で増やさない。

実装案は既存のpersonal-state HTTP compositionへの登録と、独立した一覧UseCase/reader。通常HTTP rootの登録を増やす案より既存の機能境界に収まるため前者を採った。取得後のNote材料と純粋変換は既存Note公開契約を使う。

固定source probeはendpoint callback、QueryServiceのページング、NoteFavorite pack/packManyを抽出する。sourceのPG選択とfavorite wrapperを新実装の通常listening HTTP/PGへ比較する。Note本体のpackは明示的なprojection doubleであり、本家full HTTP/server・全Note packの新規比較を主張しない。Note描画は既存render-noteの比較テストと今回のviewer-aware integrationで検証する。既存D7の64階層/256 Note上限、Meta/cache等の既知差異を引き継ぐ。
