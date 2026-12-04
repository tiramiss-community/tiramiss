# 既存Unix socketパスの置換（#565）

固定本家 `misskey-dev/misskey@8e07cf085adf7009583d234a208e30436f020e26` の `ServerService.launch()` に合わせ、通常HTTPの `listenHttp()` は `existsSync(socket)` が真なら `unlinkSync(socket)` を実行してからlistenする。変更前の新実装は `tiramiss-community/tiramiss@c8fa953c1e9934d7e78290d266e81563c3ab099c`。PR #698のchmod処理・ready前の失敗伝播・終了処理は維持する。#565・#138・#114は未完了。

## 運用上の動作

通常ファイルも削除する。symlinkはリンクを削除し、参照先を保存する。dangling symlinkは本家のexistsSyncで偽となり、残ったパスのlistenでEADDRINUSEになる。directoryはunlinkがEISDIRとなり、ready前の起動失敗になる。専用パスを割り当て、既存の重要なファイルをsocketに指定しない。

稼働中socketも置き換える。旧listenerは生存し続けるが、新しい接続は置換先へ到達する。Node.jsの旧listenerが後から終了すると置換先のパスも削除され、新listenerが生存中でも新規接続はENOENTになる。このためHTTP/Supervisorを複数起動する場合はパスを分け、同じパスの再起動では先のプロセスを完全に停止する。本家と同じnative動作であり、所有権lockや自動復旧は追加しない。

## 比較と検証

[probe.mjs](probe.mjs) は固定Gitオブジェクトからlistenのtry/catchをそのまま抽出する。実Node.js fsとnet.Serverを使い、Fastifyのlisten/readyと失敗handlerだけをadapterに置き換える。[source-observations.json](source-observations.json) は固定source・抽出本文のSHA-256と6ケースの観測を持つ。本家full server・DB・Redis・旧clusterの比較ではない。

新実装のunitは通常ファイル・stale socket・有効/dangling symlink・directory・live listenerを確認する。processは専用PostgreSQL/Redisで通常 `built/entrypoints/http.js` と `supervisor.js` を起動し、各々で通常ファイル/stale socketの置換・640の権限・HTTP404・SIGTERM後の削除、directory失敗でreadyなし/exit1、live listener置換と旧HTTP停止後のパス消失を確認する。Supervisor失敗ではHTTP/workerの2 PIDが終了し再起動しないことを確認する。全パスはテスト所有の一時ディレクトリ内に限定する。

変更前の新unit6ケースは5件失敗した（通常ファイル/stale socket/symlink/live listenerのEADDRINUSE、directoryでEISDIRにならない）。dangling symlinkは既存動作を確認する回帰ケース。全テストは新規接続を使い、keep-aliveによる旧listenerの再利用を避ける。

2026-12-04、Node.js v26.13.1 / pnpm 12.9.1、専用Compose `tira-socket-replace565`（PostgreSQL18:55865 / Redis8:56865）で、build/typecheck、近傍unit14件、近傍process39件（新規8件＋既存31件）、固定source6件が成功した。PGの既存の並行query警告があるが、これらの試験に失敗/skipはない。

```sh
node docs/superpowers/compatibility/runtime-lifecycle/socket-replacement/probe.mjs
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/http-socket-replacement.test.ts test/unit/http-listen.test.ts test/unit/http-drain.test.ts test/unit/supervisor.test.ts
BACKEND_NEXT_TEST_DB_PORT=55865 BACKEND_NEXT_TEST_REDIS_PORT=56865 pnpm --filter backend-next test:process test/processes/socket-replacement.test.ts test/processes/socket-startup.test.ts test/processes/supervisor.test.ts test/processes/children.test.ts
node --test scripts/*-contract*.test.mjs
node scripts/check-shipping.mjs --base c8fa953c1e
```

[predecessor.json](predecessor.json) と `scripts/compatibility-inputs/socket-replacement.json` は本sliceの既存3ファイルの正確な差分のみを変更前bytesへ戻す。過去の測定・hashを付け替えず、未知の追記は受け入れない。PR #698の履歴検査もこの登録済み投影で当時のcurrent bytesを復元してから比較する。socket/PID/共通投影の近傍契約16件が成功し、replacement descriptorのseal・3ファイルの両方向復元・未知の追記拒否も検査する。

`clusterLimit`/`threadPoolSize`、telemetry/logging終了順、全終了期限契約、unlinkのOS権限拒否、競合中の外部path変更は未検証・残責任。#565全体や配布・切替の完成を意味しない。
