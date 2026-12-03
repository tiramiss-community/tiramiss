# #687 の N7 比較 consumer 検査の追補

基準 `9edda6a50b`。CI [job 144219624951](https://github.com/tiramiss-community/tiramiss/actions/runs/47096747405/job/144219624951) の完全ログでは、失敗は `scripts/note-contract-posting.test.mjs` の33件だけだった。最初の原因は `note-create.test.ts` の診断用 logger import 変更による `current consumer source drift`。同じ比較行が参照する `note-notifications.test.ts` も変更されているため、各 consumer の封印済み hash を渡して既存の正確な差分投影を適用する。

比較行・観測値・測定の来歴・件数・assertion 文字列は更新しない。3つの consumer に未知の変更を加える回帰テストを追加し、実際の未記録の source drift は引き続き拒否する。quiet／verbose の製品処理、親環境の除去、生出力の検査、過去の Web 指摘対応は変更しない。

validator 自体の入力 hash も確認した。今回の基準ファイルは `11c96a6ef2b978126a8cbb6cc9ac1f63ddfb9db1ec3594f88e9b05ba5c72b3fb`。古い `instance-metadata/root-validation.json` にある `6391999b32017bbc6299c69e5cd501a21d4902fa28531fc1f94282a9a2227984` は過去の測定記録であり、この追補で新しい結果へ書き換えない。検索で見つかった既知の参照と、consumer hash を共有する `note-contract-posting-proof.test.mjs` を確認した。

修正前は posting ファイル全体が42成功・33失敗、修正後は posting と posting-proof の全109件が成功した。[n7-verification.json](n7-verification.json) に今回の入力・コマンド・保存ログを記録する。全 root 契約の最新 head CI は別途確認する。#578/#138/#135、posting 全体の状態は更新しない。
