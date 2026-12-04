# Unix socket の権限設定と起動失敗（#565）

本書はPR #698のchmod/listen sliceの記録。後続の[既存socketパス置換](../socket-replacement/README.md)で、ここに残責任として記載した既存パスのunlinkを実装した。以下の測定・比較範囲は当時の記録として保持する。

固定本家 `misskey-dev/misskey@8e07cf085adf7009583d234a208e30436f020e26` の `ServerService.launch()` の listen/chmod 部分と、新実装の通常HTTP・Supervisor入口を比較する。変更前は `tiramiss-community/tiramiss@dcdd88fe2973b714eea308ccb98ce8cf73ca2c3a`。機械同期manifestの固定SHAは変更しない。

本家は `chmodSocket` を `fs.chmodSync(socket, chmodSocket)` へそのまま渡す。新実装は `parseInt(value, 8)` により `640invalid` を受け入れていたため、非同期 `chmod(socket, value)` へそのまま渡すよう修正した。正しい八進文字列は維持し、不正な末尾を持つ値は本家と同じ `ERR_INVALID_ARG_VALUE` で起動失敗になる。

## 比較元と限界

[probe.mjs](probe.mjs) は固定Gitオブジェクトから try/catch を文字どおり取り出す。Node.jsの実 `fs`・Unix/TCP socket を使い、Fastifyの `listen` / `ready` とエラー処理だけを小さなadapterへ置き換える。正常な640、末尾不正、親ディレクトリなし、TCP port使用中の4ケースを実行し、[source-observations.json](source-observations.json) に入力元SHA・ファイル/抽出本文のSHA-256・観測を残す。JSONは新実装のprocess試験の期待値として読む。本家full server・DB・Redis・旧clusterの比較ではなく、本家の失敗後の終了/cleanupはこのprobeから主張しない。

```sh
node docs/superpowers/compatibility/runtime-lifecycle/socket/probe.mjs
```

本家は listen 前に既存pathを無条件でunlinkする。これには既存の通常ファイルや使用中socketも含まれる。今回の変更は削除の所有権方針を追加せず、新実装は既存pathで引き続きlistenを拒否する。この差異を承認済み・解消済みとは扱わず、#565の残責任として維持する。

## 新実装の通常入口

`test/processes/socket-startup.test.ts` はmigration済みの専用PostgreSQL・Redisを使い、built/entrypoints/http.js と supervisor.js をそれぞれ起動する。socket pathは試験専用の一時ディレクトリ内に置く。試験専用のNode preloadは実際のchild_process.forkのPIDをIPCで観測するだけで、実際のfork・HTTP・workerや業務依存は置き換えない。

| ケース（各HTTP / Supervisor） | 結果 |
| --- | --- |
| `chmodSocket: '640'` | ready時の実socket modeが640、HTTP404で応答、SIGINTでexit0・socket削除 |
| `chmodSocket: '640invalid'` | ready通知なし・exit1・本家と同じエラー・socket削除 |
| socket親ディレクトリなし | ready通知なし・exit1・本家と同じEACCES（実行環境のUnix socketエラー） |
| 別serverがTCP portを使用中 | ready通知なし・exit1・本家と同じEADDRINUSE |

Supervisorの失敗ケースでは、preloadでHTTP/workerの2 PIDを観測し、全体がfailedとして停止し、両PIDへのsignal 0がESRCHになることも確認する。これらのケースで自動再起動や兄弟の残存はない。chmodのOS権限拒否、既存socket/ファイルの置換、listen失敗の全エラー診断文字列、telemetry/logging終了順や`clusterLimit`/`threadPoolSize`は検証対象外。#565・#138・#114は未完了。

2026-12-04、Node.js v26.13.1 / pnpm 12.9.1、専用Compose `tira-socket565`（PG18:55565 / Redis8:56565）で実行した。変更前のmalformed process2ケースはreadyになり失敗し、修正後の8ケースは成功した。PostgreSQL既存の並行query警告は残るが、失敗やskipはない。

```sh
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
BACKEND_NEXT_TEST_DB_PORT=55565 BACKEND_NEXT_TEST_REDIS_PORT=56565 pnpm --filter backend-next test:process test/processes/socket-startup.test.ts
node scripts/check-shipping.mjs --base dcdd88fe29
```

predecessor.jsonとscripts/compatibility-inputs/socket-startup.jsonはchmod修正の1箇所だけを正確な変更前bytesへ投影する。未知の追記は投影せず拒否する。過去のPID slice記録・件数・hashは更新しない。このsliceは共有の全体台帳の状態を変更しない。
