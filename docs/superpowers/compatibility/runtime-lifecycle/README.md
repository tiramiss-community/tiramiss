# 起動・終了の互換性（#565）

このsliceは `config:pidFile` の通常Supervisor入口だけを扱う。#565、親#138、全体#114は未完了。

## 固定入力とsourceの確認

- 本家: `misskey-dev/misskey` の `8e07cf085adf7009583d234a208e30436f020e26`。機械同期manifestも同じSHAを維持する。
- 新実装の変更前: `tiramiss-community/tiramiss` の `f479b4515867c3583dac59345ed05002b191f66e`。
- [本家config.ts](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/config.ts) は `pidFile` をそのまま引き継ぐ。
- [本家master.ts](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/boot/master.ts) の `masterMain()` は初期化のtry内で `if (config.pidFile) fs.writeFileSync(config.pidFile, process.pid.toString())` を実行し、失敗時は子を起動する前にexit 1となる。終了時のunlinkは行わない。

固定sourceを読み、同じ文をNode.jsの実ファイルへ実行する限定probeで、絶対/相対path、新規作成、長い既存内容の切詰め、改行なしのPID、空文字で無操作、ENOENT/EISDIRのnative errorを確認した。これは本家full serverの起動・終了を実測した結果ではない。

## 実装と受入検証

`src/config/load-config.ts` はトップレベルの `pidFile` を読む。`src/entrypoints/supervisor.ts` は設定・loggerの初期化後、`runSupervisor()` の呼出前に同じ同期書込みを行う。HTTP/workerの子は書き換えない。相対pathは設定ファイルの場所ではなく起動時の作業ディレクトリを基準にする。

| 入力・場面 | 通常入口で確認した結果 |
| --- | --- |
| 絶対path、ファイルなし | SupervisorのPIDを改行なしで新規作成し、全子のready後も同じ内容 |
| 作業ディレクトリ相対path、長い既存内容 | 既存内容を切り詰め、SupervisorのPIDへ上書き |
| SIGTERM / SIGINT | 正常終了し、PIDファイルを残す |
| 親ディレクトリなし / directoryを指定 | ENOENT / EISDIRを起動失敗として記録し、readyなしでexit 1 |
| 空文字（設定unit / 本家source probe） | 設定値の保持と、本家の無操作を確認 |
| 文字列以外 | 既存の設定検証方式に従い `INVALID_CONFIG` と `field: pidFile` で拒否 |

PIDファイルは排他lockでもready・生存の証明でもない。本家と同様、PID再利用や既存内容による起動拒否・自動削除の保証を追加しない。単独 `start:http` / `start:worker` はSupervisorのPIDファイルを操作しない。

2026-12-04、Node.js v26.13.1 / pnpm 12.9.1、専用Compose `backend-next-lifecycle-565`（PostgreSQL 18 port 56532 / Redis 8 port 57479）で実行した。設定unit 71件と、通常Supervisor/children process 23件が成功した。新規テストは変更前に設定無視・既存内容維持・書込み失敗の未検出で失敗することを確認した。

```sh
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/config.test.ts
BACKEND_NEXT_TEST_DB_PORT=56532 BACKEND_NEXT_TEST_REDIS_PORT=57479 pnpm --filter backend-next test:process test/processes/supervisor.test.ts test/processes/children.test.ts
```

`predecessor.json` と `scripts/compatibility-inputs/pid-file.json` は今回の既存入力10ファイルの正確な差分だけを基準コミットへ戻す。過去の測定・入力hashは更新せず、未知の追記は投影せずに拒否する。これにより旧設定・process補助・対応表を参照する履歴検査を維持する。

PID以外の既存プロセステストも再実行したが、今回の実装範囲はPIDに限る。`clusterLimit`・`threadPoolSize`、chmod/listen失敗の全経路、telemetry/logging終了順など#565の残契約は後続で検証・実装する。全体の設定互換性や配布・切替の完成を主張しない。
