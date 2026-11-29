# serverStats / queueStats の横断比較（#468）

固定本家 `8e07cf085adf7009583d234a208e30436f020e26`、実装基準は #467 / PR #659 マージ後の `db4ddace2e`。既存の [serverStats](../server-stats/README.md) と [queueStats](../queue-admin/README.md) の producer・単一 HTTP observer・公開 reader を使い、runtime を変更せず同時購読と寿命を比較する。

両 channel は guest・native credential・`read:account` app に公開する。app の WebSocket upgrade に必要な `read:account`、停止ユーザー等の既存認可を維持する。source の Connection 単体観測は upgrade を迂回するため、実トークンの到達性は実 WebSocket 試験で区別する。

| 契約 | serverStats | queueStats |
| --- | --- | --- |
| producer の初回 / 周期 | 即時 / 2秒 | 即時 / 10秒 |
| 履歴 | 最新先頭200件、メモリ内 | 最新先頭200件、メモリ内 |
| `requestLog` body | object | object、`id:string`、`length:number` |
| 件数 | JS `slice(0, length)` coercion | 有効な number の JS slice（負数・小数・0を含む） |
| wire | `stats` / `statsLog`、購読 ID に返す | 同左 |
| 同一接続での別 ID 重複 | 無視、追加 ack なし | 同左 |

即時値は producer 開始時の観測であり、新しい購読ごとの replay はしない。履歴を得るには `ch` / `channel` の `requestLog` を使う。相関用 body.id を response に含めない。同一 ID の connect は旧購読を先に解除する。その後、指定した共有 channel が別 ID で存在すれば新購読を無視するため、旧購読も新しい ack も残らない。

## 固定 source の再実行

```sh
node docs/superpowers/compatibility/stats-channels/source-probe.mjs --check
pnpm --filter backend-next test test/unit/server-stats test/unit/stream
```

`source-probe.mjs` は git object から Connection の connect/disconnect/channel-message/dispose、両 channel の資格・共有 field と init/onStats/onMessage/dispose、両 producer の start/dispose を抽出する。各5ソースの blob/hash と corpus hash を保存し、producer の interval は固定本家のトップレベル宣言から取得する。記録した周期と本家宣言の一致も検査する。Nest DI・event bus・QueueEvents・timer・計測値は明示 double。本家 full Nest server・socket・PG・Redis・OS の比較ではない。`--check` は期待値を更新せず bytes を照合し、省略時だけ observations.json を生成する。

同じ時計で初回から2秒ずつ進め、server 1,006 / queue 202 samples を得る。各20種の request を両 channel へ送り、全 sample・全履歴の SHA-256、件数・両端と無応答を比較する。200件の保持境界、中間の順序、0・負数・小数・過大件数、文字列・null・boolean・array・object length、id/length 欠落、非string/空string id、非object body、未知操作を含む。3資格の Connection では両 channel の同時購読、共有重複、同一 ID 置換、明示切断、再接続、dispose 後の無配信と listener 0 を照合する。

## 実依存と実プロセス

専用 Compose project `tira-stats468`、PostgreSQL `55468` / Redis `56368` を使う。

```sh
BACKEND_NEXT_TEST_DB_PORT=55468 BACKEND_NEXT_TEST_REDIS_PORT=56368 docker compose -p tira-stats468 -f packages/backend-next/compose.test.yml up -d --wait postgres redis
pnpm --filter backend-next... build
BACKEND_NEXT_TEST_DB_PORT=55468 BACKEND_NEXT_TEST_REDIS_PORT=56368 pnpm --filter backend-next test:integration test/integration/stats-channels.test.ts test/integration/queue-stats.test.ts
BACKEND_NEXT_TEST_DB_PORT=55468 BACKEND_NEXT_TEST_REDIS_PORT=56368 pnpm --filter backend-next test:process test/processes/server-stats.test.ts test/processes/queue-admin.test.ts
```

R4 の横断試験は guest・native・MiApp に紐付く実 app token の3資格・実 listening WebSocket・実 PG/Redis/BullMQ を通し、同時購読、2秒/10秒の配信、40履歴要求、応答の購読者分離、同一 ID 置換・明示切断・socket close・HTTP close を確認する。3接続でも QueueEvents の blocking connection は deliver/inbox の2本だけで、HTTP 停止後は0本。開始済み sampler を閉じた後に interval は0となり、遅延配信もない。metric 値と interval はこの横断試験では double。実 OS と通常 HTTP entrypoint の SIGTERM、無効/daemon抑止、setup失敗cleanup は既存 serverStats process 試験を別に再実行する。実 QueueEvents / 管理操作 / 開始済み仕事の SIGTERM drain は既存 queue-admin process 試験で確認する。

app fixture は `MiAccessToken.appId` を実 `MiApp` に結び、`MiApp.permission` だけへ `read:account` を設定する。token 自体の permission が空でも upgrade が成功し、両 channel の周期値が届く。履歴要求40件・同一 ID の置換・明示切断は guest が実行した。native と app には guest 宛ての履歴が届かず、HTTP 停止時に残っていた app 接続が閉じることも確認した。逆に MiApp の permission が空で token 自体だけに `read:account` がある場合は、実 upgrade が401となり購読を作らないことを確認する。

購読前に両 producer の初回履歴が完成するのを待ち、周期値は購読後の snapshot 以降のフレームから選ぶ。guest・native・app それぞれの serverStats 実配信を待つ。listen/streaming の setup 失敗を注入し、既に開いた HTTP、app の後続処理、observer、sampler interval を解放する試験も含む。

R1–R3 の receipt にある実接続の「app」は、`appId: null` の `MiAccessToken.permission` へ `read:account` を持つ MiAuth 形式の access token だった。これらは guest・native・app未連携 access token の測定であり、MiApp.permission を権限源にした到達性の証明には使わない。旧 receipt は bytes を変更せず保持し、現行 receipt の `historicalScopeCorrections` で当時の範囲を明示する。既存 `queue-stats.test.ts` の `read-account-app` fixture も app未連携のままなので、本資料の MiApp 分岐の証拠は R4 の新横断試験と拒否試験に限定する。source oracle の actor 名は認証後の permission double であり、DB の appId 分岐を実行した記録ではない。

現行入力 hash・ログ hash・件数・初回の fixture/typecheck 修正は [current-evidence.json](current-evidence.json)。既存 pg concurrent query の deprecation warning は残る。対応表の `responsibility:stream-channels:29` は行名が示す Xev のプロセス間協調を未導入・未実測のため `partial` を維持する。公開配送・履歴・寿命の比較結果と区別する。統計 daemon の所有権移動、Xev の再導入、永続履歴、全 stream channel や親 #189/#138/#114 の完成は含めない。単一 HTTP reader への置換、source の未応答 once listener を残さないこと、開始済み観測を停止時に待つこと等の既存承認差異を維持し、新しい保証を追加しない。
