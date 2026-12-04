# #578: 通常ログの循環値・長大値

基準 develop `e49ae62f78`、固定本家 `8e07cf085adf7009583d234a208e30436f020e26`。通常 logger の JSON/pretty 共通の属性正規化を実装する。レベル・domain・環境変数・形式は既存実装を使う。#578 と親 #138、#135 の logging 全体は未完了のまま維持する。

循環参照は `[Circular]`、深さ6以上のコンテナと100件を超える要素は `[Truncated]` とする。共有する参照を別の経路から使う場合は循環と区別する。文字列は UTF-8 の8KiB以内でコードポイントを分断せず、追加属性全体は JSON エスケープ後の64KiB以内に収める。予約済みの時刻・level・event・process・pid は属性の後に追加し、切詰め対象の属性と分ける。event と process 自体の長さはこの上限に含めない。bigint、Date、非有限数、function/symbol、通常オブジェクト以外もJSON出力できる値へ変換する。属性の読み出し失敗を固定マーカーにし、秘密対象の getter は読み出さない。

既存の秘密キー判定を維持する。raw Error の message/stack は出さず、name/code と明示的な DiagnosticError の details だけを再帰的に正規化する。この Error 方針は本家 serializeLogError と同等と主張しない。

## 固定ソースとの比較

[reference-values.cjs](reference-values.cjs) は固定 Git blob の実際の `LogNormalizer.normalizeLogAttributes` を TypeScript 変換して実行する。ソースのバイト複製とSHA-256を保存し、CIでは `--fixtures` から再現できる。明示した host builtins 以外にアプリケーションの double は使わない。本家 full server を起動した測定ではない。

[固定観測](source-observations.json) の9ケースは、循環・共有参照・型変換・UTF-8文字列・深さ・配列・オブジェクト・getter・秘密除去を検査する。新実装の実 logger の出力属性の JSON hash/byte数を直接照合する。

総量を超える属性の選択は本家との既知差として残す。追加の aggregate ケースは本家と新実装それぞれの64KiB以内の出力を測定し、内容の不一致も明示的に検査する。本家は正規化後に全体を縮める。新実装は途中の読み出しと文字列の割当も制限するため、64KiBの共有予算と10,000値の訪問上限を使い、8KiBを超えるキーも省略する。最終のサイズ計測は木全体の巨大な JSON 文字列を作らず、残したキー・値のサイズを加算する。予算不足時の残す項目やマーカー位置は本家同等と主張しない。undefined のオブジェクト属性は従来の省略契約を維持する（本家の固定マーカーとは差がある）。detailed profile は追加しない。これは本家の通常上限をこの logger へ接続する限定実装であり、#135 の契約行を対応済みに昇格しない。

## 検証

単体試験で設定と秘密除去を含む logger の既存動作、固定9ケース、循環DiagnosticError、UTF-8、エスケープされた長大値、上限到達後の読み出し停止を確認する。process試験は実ビルドの logger を heap上限64MiBの子で呼び、100×100の共有属性を出力してもJSON/pretty両方が64KiB属性以内に収まり、次のログが出ることを確認する。Supervisor/HTTP/workerの通常起動・DB/Redis・終了処理はこのprocess試験の測定対象に含めない。

[verification.json](verification.json) に実行結果と入力hashを残す。初回の全単体実行はdefault Node26と既設re2のABI差により38 suiteのimportが失敗し、5,982 testが成功した。その記録も保持し、Node24による再実行と区別する。R1のNode24実行は単体7,119件成功・1件skip、近傍52件・process2件成功、build/typecheckと出荷前検査が成功した。旧receiptは変更せず、loggerの正確な変更だけを[有限patch](predecessor.json)から復元する。未知の変更は旧検査へそのまま渡す。

```sh
node docs/superpowers/compatibility/logging-values/reference-values.cjs /path/to/upstream-git
node docs/superpowers/compatibility/logging-values/reference-values.cjs --fixtures
pnpm --filter backend-next test test/unit/logging-values.test.ts test/unit/logging-values-source.test.ts test/unit/logger.test.ts test/unit/logging-format.test.ts
pnpm --filter backend-next test:process test/processes/logging-values.test.ts
node --test scripts/logging-values-contract.test.mjs scripts/logging-formats-contract.test.mjs scripts/worker-logging-contract.test.mjs scripts/log-thresholds-contract.test.mjs scripts/log-environment-contract.test.mjs
```

bootstrapの環境/マシン情報、未処理拒否/例外、API/client/chart設定、期限付きflush、既定形式と識別項目の残比較は #578 に残す。全体の完了・本番切替を主張しない。

## R2: 長い属性名を省略した後の診断項目

独立レビューで、8KiBを超える属性名を省略した時点で後続のerror/jobIdも落ちることを確認した。R2ではそのキーを読み出さずに飛ばし、切詰めマーカーと後続の通常項目を残す。新しい回帰試験の失敗を確認してから修正し、近傍53件・全単体7,120件成功（1件skip）・process2件・比較記録13件、build/typecheck・出荷前検査が成功した。R1のreceiptは [verification-r1.json](verification-r1.json) にバイト同一で保持し、元ログも変更しない。R2のログは別名で保存し、変更したhelperと試験の有限patchだけを [revision-r2.json](revision-r2.json) に登録する。

## R3: Webレビューの予算・キー選択

レビューコメント4793814515/4793814520を現行コードで確認した。通常属性は値を読み出し、undefinedなら予算を消費せず省略する。値の読み出し前にキー長と予算内に収まるかを確認し、収まらないキーはマーカーを付けて飛ばすため、そのgetterを読まずに後続の短いjobId等を残せる。秘密対象のgetterは引き続き読まない。8個の8192バイトundefinedキー、予算に収まらないエスケープを含むキー、後続の診断項目を回帰試験で確認した。

入力オブジェクトの全キーに対するObject.keys(...).sort()を、列挙中にUTF-16辞書順の先頭100キーだけを保持する処理へ置き換えた。数値キー・補助平面文字・非列挙キー・逆挿入順でも従来と同じ100件を選び、選択した値のgetterだけを読むことを確認する。同じ選択を保つには全キーを調べる必要があり、列挙全体のCPU時間やJavaScriptエンジン内部の列挙用割当を入力サイズから独立した上限とは主張しない。

近傍56件、全単体7,123件成功（1件skip）、10万キーを逆挿入した入力を64MiB heapで扱う実ビルドprocess2件、比較記録14件、build/typecheck・出荷前検査が成功した。予算内判定前のgetter読出しによる修正前失敗も別ログで保持する。R2 receiptを [verification-r2.json](verification-r2.json) にバイト同一で保存し、元ログを変更しない。R3の3入力の有限patchは [revision-r3.json](revision-r3.json)、測定は別名ログと現行receiptを使う。契約検査はR2→R1まで全測定を遡って検証し、未知の変更を拒否する。

## 最終サイズ調整と巨大bigintのレビュー追補

レビュー4793951826のケースで、約63KiBの先行属性と多数の省略マーカーを含む配列により、最終調整が後続のerror/jobIdまで落とすことを再現した。オブジェクトの最終調整では収まらない属性だけを飛ばし、後続の小さい診断項目を残す。bigintは符号を含む10進表現が8KiBを超えるか固定閾値で先に判定し、超える場合はtoString前に`[Truncated]`とする。正負の境界値と100万桁を超える値を確認する。この巨大bigintの固定マーカーは、本家が10進文字列化した後で先頭を残す処理とは既知の差となる。明らかに上限を超える文字列・キーはlengthで判定し、全体のUTF-8バイト計測を避ける。

Node24で近傍58件（固定ソース比較を含む）・実ビルドprocess2件・比較記録15件、build/typecheck・lint/SPDX/locale検査が成功した。今回の狭い修正には近傍検証を選び、広域unitは再実行していない。R3までのreceiptと元ログは変更しない。既存の固定入力検査に必要な2入力の有限patchだけをrevision-r4.jsonへ登録し、未知の変更の拒否も検査する。新しい測定receipt・実行ログは追加しない。

## CIで確認した入れ子の診断詳細

`note-featured` と `note-hashtags` の既存結合試験が、深さ6で `DiagnosticError.details` を切り詰めるため、後続処理の内側にあるRedisコマンド名とPGエラーコードを失っていた。両ファイルを専用PG/Redis（project `tira-logging-dec4-diagnostics`、ports58493/58494）で実行し、同じ2件の失敗を再現した。

通常属性の深さ6は維持し、内部で作るDiagnosticError表示用recordのdetailsだけに独立した深さ枠を与える。DiagnosticError連鎖自体は6段、全体のbyte・訪問数・要素数・循環検出も引き続き制限する。raw Errorのmessage/stackを出さず、明示的に選んだcodeと秘匿処理済みdetailsを残す方針は維持する。各アダプタの安全な詳細を外側の集約エラーで失わないための新実装側の契約であり、本家の全Error直列化との一致を主張しない。

既存の結合試験の期待値は変更せず、2ファイル40件が成功した。近傍60件は入れ子のcode/command、診断連鎖の上限、循環と通常属性の既存上限を確認する。実ビルドprocess2件・比較記録16件・build/typecheck・出荷前検査も成功した。専用コンテナは検証後に削除した。R3までの測定receipt・ログは変更せず、2入力の有限patchだけをrevision-diagnostics.jsonに登録する。
