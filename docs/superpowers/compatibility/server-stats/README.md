# ServerStats producer / public stream (#467)

固定本家は `8e07cf085adf7009583d234a208e30436f020e26`。新実装の通常 HTTP 子プロセスが、起動時の `enableServerMachineStats` を読み、初回即時・2秒周期で os-utils の CPU fraction と systeminformation の memory/default-interface network/disksIO を観測する。CPU は小数3桁、他は小数1桁へ丸め、network/disk の負値は0へ補正する。disk の欠落値・取得失敗は0を使う。履歴はメモリ内の最新先頭200件で、再起動を跨がない。

公開 `serverStats` channel は共有購読で credential を要求しない。既存 upgrade の認証/認可は維持する。`ch` / `channel` の `requestLog` は object だけを要求し、`length` の JS slice coercion を保つ。`stats` / `statsLog` の wire payload と channel ID は本家と同じ。`requestServerStatsLog` → `serverStatsLog:<id>` の Xev 協調は、既存の単一 HTTP プロセス構成に合わせた狭い reader へ置き換える。相関用 id は wire 出力へ含めない。無効時も channel は登録するが、stats/log を返信せず、未応答の once listener を保持しない。

`NODE_ENV=test` または truthy な `MK_NO_DAEMONS` では起動しない。本家 `boot/common.ts` / `env.ts` の ServerStats 起動条件を維持する。CLI の help/ping は元から HTTP を起動しない。全 daemon の mode や起動設定全体 (#565) を完成したという意味ではない。

## 固定本家比較

`source-probe.mjs` は Git object から本家 producer の `start/dispose` と channel の `init/onStats/onMessage/dispose` を抽出して実行する。計測値・timer・event bus は明示 double。`corpus.json` の7ケースから、初回値、丸め、負値/欠落値、202件後の200件保持、slice coercion、無効、非object request、解除後の無配信を観測する。配列全体の SHA-256 と件数・両端を比較するため、中間サンプルの不一致も検出する。新実装への直接比較は `test/unit/server-stats/source-compat.test.ts`。本家 full Nest server・実 OS/PG/Redis を起動した比較ではない。

```sh
node docs/superpowers/compatibility/server-stats/source-probe.mjs
pnpm --filter backend-next test test/unit/server-stats test/unit/stream
```

計測 adapter の単体試験は os-utils callback、default interface の選択、先頭 network result、disk rejection の0 fallback、memory/network rejection の伝播を double で検証する。sampler 試験は固定 timer で2秒周期、発行前履歴、200件境界、失敗後の次周期回復、停止中の取得待機と遅延結果の抑止を検証する。

## 実プロセス検証

専用 Compose project `tira-round467`、PG `55447` / Redis `56397` で通常 entrypoint `built/entrypoints/http.js` を起動する。Meta を実 PG へ保存し、guest の実 WebSocket で実 machine stats・履歴・切断後の新 channel への周期配信・SIGTERM 終了0を検証する。Meta 無効、`NODE_ENV=test`、`MK_NO_DAEMONS=1` の3条件は2.5秒待って log を含め無配信であることを確認する。実環境の metric acquisition failure は発生させていない。取得失敗は上記の double 試験と区別する。

```sh
BACKEND_NEXT_TEST_DB_PORT=55447 BACKEND_NEXT_TEST_REDIS_PORT=56397 docker compose -p tira-round467 -f packages/backend-next/compose.test.yml up -d --wait postgres redis
pnpm --filter backend-next... build
BACKEND_NEXT_TEST_DB_PORT=55447 BACKEND_NEXT_TEST_REDIS_PORT=56397 pnpm --filter backend-next test:process test/processes/server-stats.test.ts test/processes/posting-websocket.test.ts
```

実測の入力 hash・コマンド・結果は `current-evidence.json`。通常 stream 近傍単体330件、実 process6件、build/typecheck/sync/変更ファイル lint/SPDX/locale を記録する。pg の既存 query deprecation warning は残る。

## 寿命と差異

取得失敗は `server-stats.sample-failed` で診断し、その回の sample を捨て、次の既存周期で観測する。独自の retry を追加しない。本家の未処理 rejection は [UF-022](../../../backend-next/upstream-findings/packages/backend/src/daemons/ServerStatsService.md) に残す。停止では timer と subscriber を解放し、開始済み取得を既存の終了期限内で待ち、停止後の結果は発行しない。本家の producer request listener と未応答 once listener の寿命不足は再現しない。PG/Redis の追加永続状態・再起動復旧保証は追加しない。

`compatibility-predecessor.json` と `scripts/compatibility-inputs/server-stats.json` は、この有限な変更の既存共有ファイルだけを元の hash へ戻す比較用 view を登録する。過去の測定を今回の測定へ読み替えず、未知の変更は既存 guard へそのまま渡す。今回の計測は QueueStats・公開 status API (#529)・容量 collector (#166)・全 stream channel・親 #138/#114 全体の完成を示さない。

依存ファイルの有限な移行は #529 の `468e2fa93d` の package/lock bytes を基点に、os-utils だけを追加した。その他の共有ファイルは `16705d044a` を基点にする。`compatibility-predecessor.json` の `dependencyBaseline` と依存2ファイルの `baseline` に両者を区別する。単独 worktree の履歴 reader 確認時だけ、#529 の descriptor と predecessor proof を同版からコピーして利用した。これら2ファイルは #467 の commit に含めず、統合 PR が #529 の成果として提供する。

## PR #659 の process 試験修正（R3）

setup の失敗でも helper が取得済みの socket・子プロセス・一時設定を解放する。open/error/early-close の待機は `once` と共有 AbortSignal で終了時に解除し、setup と cleanup が両方失敗した場合は両者を AggregateError で残す。実 CLI 子の ready 前終了と、実 HTTP 子が動作中の WebSocket 接続拒否で後始末を検証した。通常の履歴試験は requestLog 前に追加2周期、statsLog 後にも次周期を待ち、statsLog の index より前の最後の stats と照合する。

R3 の測定は process6件（正常1・抑止3・setup失敗2）、typecheck、shipping、記録guard3件。通常の OS 計測と、接続拒否/ready前終了は実プロセスで検証した。初回の RED は ready rejection の注入と追加周期による旧比較の失敗2件を記録し、最終試験では実 ready 前終了へ置き換えた。新たな全単体・全process成功は主張しない。R2 の receipt を `r2-evidence.json` へ完全な bytes のまま保存し、R1 への参照も保持する。今回の実行入力とログは `current-evidence.json` を参照する。
