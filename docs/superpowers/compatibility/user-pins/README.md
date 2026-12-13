# ユーザーの投稿ピン留め #410

本家 `8e07cf085adf7009583d234a208e30436f020e26` と基点 `69e77a8fa39effb20274ce29b680841fa4ad3f6d` を固定した。通常 HTTP の `POST /api/i/pin` と `POST /api/i/unpin` は同期済み `UserNotePining` を更新する。両方とも資格と `write:account` scope を要し、凍結を拒否する。移行済みアカウントは pin で拒否し、unpin を許可する。追加時は本人の Note の存在、Role の `pinLimit`、重複の順で判定する。解除対象が未 pin でも、本人の Note であれば成功し、公開条件を満たす場合は Remove を配送する。

成功レスポンスは本人の `id`、pin 行 ID 降順の `pinnedNoteIds` と閲覧者本人として描画した `pinnedNotes` を返す。残りの `MeDetailed` 項目は #297 / #338 の共通 packer に残るため、API 台帳の状態は partial。pin 行の再読込は primary で行う。既存の featured GET は保存行を読む。

ローカルアカウントの非 `localOnly` な public/home Note の変更だけ、同一 ID の Add/Remove を remote follower と accepted relay に投入する。followers では shared inbox を優先し、なければ個別 inbox を使う。relay 用のコピーに Public 宛先と Linked Data 署名が付き、worker は各送信の HTTP 署名と Digest を生成する。配送先の失敗は通常の deliver retry で扱う。DB の確定後に producer を開始し、HTTP は配送の終了を待たない。HTTP の停止時は開始済みの投入を待つ。同じ Note の Add/Remove は、同じ宛先でも再試行によって到着順が前後し得る。固定本家も pin と unpin からそれぞれ非同期に配送を始め、配送ジョブごとに backoff を適用する。[本家の pin/unpin 配送開始](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/NotePiningService.ts#L79-L125)・[本家 deliver worker の backoff](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/queue/QueueProcessorService.ts#L285-L293)

## 承認済みの本家との差異

- #410 のユーザー決定により、同じユーザーの追加を PostgreSQL の行ロックで直列化する。上限 1 で異なる Note を同時に追加すると、本家メソッドの比較では両方が成功する条件でも、新実装で保存されるのは一方だけ。
- #410 のユーザー決定により、削除が成功してから Remove 配送と応答の読取を始める。本家メソッドの比較では DELETE を止めても配送と pack が先に進む。実 PostgreSQL で DELETE を止めてから失敗させると、新実装は 500 を返し、既存の pin 行を保持して配送を投入しない。

両方の差異と本家の対象箇所は [UF-041](../../../backend-next/upstream-findings/packages/backend/src/core/NotePiningService.md) に記録した。Role の判定は既存評価器と現在の DB 材料を使う。Role キャッシュの鮮度、replica の遅延、および 単独 Note のグラフ予算の本家比較は対象外。

## 比較範囲と再実行

`source-probe.mjs` は固定 Git object の i/pin・i/unpin の schema/meta/callback、ApiError、NotePiningService、ApRendererService と文脈、DeliverManager.execute、RelayService の対象メソッドを実行し、25 観測を `observations.json` へ記録する。repository・Role・ID・本人 pack・queue・relay 署名には明示的な double を用いる。本人の pin 部分以外と本家フルサーバーの実 HTTP/PG はこの計測に含まない。

実 HTTP/PG/Redis テストでは 23 件を source 観測と照合し、実トークンの認証と scope・移行順、保存済み順序、Role 採用と並行上限、DELETE のブロックと失敗、対象外の配送抑止を確認する。通常 Supervisor の HTTP と worker を通した試験では、shared/個別 inbox と accepted relay の受信データを source 観測と比較し、受信本文から両署名と Digest を検証する。shared inbox を一時的に 503 にし、Remove 後にも通常の 60–72 秒 backoff で同じ Add 本文が再送され、削除済み DB 行が復活しないことを確認する。既存 featured の単体・実 HTTP テストも実行する。

検証には Node 26.4.0 と pnpm 12.9.1 を使用する。専用 Compose の PG 55410、Redis 56410 と動的 HTTP ポートを使用した。実行手順は [backend-next の README](../../../../packages/backend-next/README.md) を参照。

```sh
export BACKEND_NEXT_TEST_DB_PORT=55410 BACKEND_NEXT_TEST_REDIS_PORT=56410
docker compose -p b742-410 -f packages/backend-next/compose.test.yml up -d --wait postgres redis
pnpm --filter backend-upstream sync:check
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
node docs/superpowers/compatibility/user-pins/source-probe.mjs --check
pnpm --filter backend-next test test/unit/composition/http-app.test.ts test/unit/federation/local-featured.test.ts
pnpm --filter backend-next test:integration test/integration/user-pins.test.ts test/integration/local-featured-http.test.ts
pnpm --filter backend-next test:process test/processes/user-pins.test.ts
node scripts/backend-contract-inventory.mjs --check
node scripts/check-shipping.mjs --base 69e77a8fa3
```

実測は固定本家 25 観測、近傍単体 128 件、実 HTTP/PG/Redis 40 件、Supervisor 1 件が PASS。実行入力とコマンドは [検証記録](current-evidence.json) を参照。共有ファイルは 9 入力を SHA-256 で照合し、指定した過去のバイト列を復元できることを確認した。root 全契約の先行実行では projection 登録前と、実行中のルート登録テスト更新で不一致が出た。最終入力での全契約実行は統合側で確認する。

独立レビュー後、Role の有効期限をユーザー行ロックの取得と Role 材料の読取後に評価するよう修正した。基本上限 0・期限付き Role 上限 1 を設定し、実 PostgreSQL のロック待ちの間にテスト時計を期限後へ進めた。修正前は HTTP 200、修正後は `PIN_LIMIT_EXCEEDED` の HTTP 400 となり、pin 行も配送 job も作られなかった。修正後は固定本家 25 観測、単体 128 件、実 HTTP/PG/Redis 41 件と build・typecheck・shipping が PASS。[検証記録](current-evidence.json)

外部レビュー後、pin 応答のグラフ読取を分割した。複数の pin とその参照先が一つの計画の読取予算を超える場合は、pin 行 ID の順序を保って分割する。各計画には既定のグラフ予算が適用される。実 HTTP/PG では `pinLimit: 300` で 256 件目と 257 件目を順に追加した。修正前は 257 件目の保存後に `NOTE_READ_BUDGET` で 500 となった。修正後は両方で 200 を返し、保存行と応答の順序が一致し、再投稿内の返信も応答に含まれた。[検証記録](current-evidence.json)

CHANGELOG 候補は「backend-next でプロフィールの投稿ピン留めと解除をサポートし、連合先へ更新を配信する。」
