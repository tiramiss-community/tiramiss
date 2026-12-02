# Web Push registration #372

固定本家 `8e07cf085adf7009583d234a208e30436f020e26`、fork基点 `b489f358a0`。親#177・全体#114を確認した独立sliceで、先行依存はない。

通常HTTPの `sw/register`・`sw/show-registration`・`sw/update-registration`・`sw/unregister`、固定Entityの機械同期、購読cacheを実装する。前3 APIは本家のsecure条件を保ち、native資格だけを受理する。guest/appは入力検査より前に `ACCESS_DENIED`、不正tokenは認証失敗、native凍結は入力検査より前に拒否する。

登録はHTTPS・URL資格情報なしを要求する。重複はuser/endpoint/auth/publickey一致で判定し、sendReadMessageの保存値を維持する。既定false。show/updateはuser/endpointで検索し、URLの追加検査をしない。不明showは204、不明updateは本家の先頭空白付きerror IDを維持する。unregisterは3要素完全一致で、資格ありなら本人分、guestなら全アカウント分を削除する。app/凍結資格でも公開解除を利用できる。解除quotaは本家の30回/時間とRole factor・任意guest IP制限を保つ。

業務moduleは認可・入力・登録/解除判断を所有し、TypeORM adapterはCRUDだけを実行する。Entityはmanifestから同期し、既存migrationを変更しない。本家と同じく同時登録の独自一意性保証は追加していない。

`pushSubscriptions` はHTTPとworker各runtimeにあり、後続#374から使う狭いfetch/refresh契約を提供する。Redis key `kvcache:userSwSubscriptions:<userId>`、TTL1時間、プロセス内memory3分を維持する。登録/更新/解除の保存後にrefreshを開始し、HTTPは完了を待たない。既登録再登録・不明解除ではrefreshしない。他プロセスへの即時失効通知は追加しない。refresh失敗は診断し、確定済み保存のHTTP成功を維持する。停止時は開始済みcache仕事を待つ。

`source-probe.mjs` は固定Git blobsから4 callback・meta・paramDef、endpoint検証method、cache2クラスを抽出する。26ケースの入力、戻り値、保存、refresh対象を `observations.json` に固定する。repository・ID・Metaは明示したdoubleで、本家full HTTP起動ではない。`cache-source.json` は同じprobeが抽出・照合する。fixture childはこの本家cacheと新cacheを別々のNodeプロセスで動かし、実PG/Redisの同じ操作列を比較する。時刻は明示的なclock、Redis期限切れは実keyの短縮で検証し、3分/1時間の実時間待機は行わない。

通常listening HTTP/実PGは同じ26ケース、native/app/guest/不正token/凍結、quota、refresh失敗、DB例外、列幅/FK/CASCADE、migration履歴とpending schema DDLゼロを検証する。HTTPの内部DB例外文言や乱数診断IDの完全一致は主張しない。

```sh
pnpm --filter backend-upstream sync:check
pnpm --filter backend-upstream test
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
node docs/superpowers/compatibility/push-registration/source-probe.mjs --check
pnpm --filter backend-next test test/unit/push-registration test/unit/access test/unit/http/endpoint-access.test.ts test/unit/composition/http-app.test.ts
BACKEND_NEXT_TEST_DB_PORT=55472 BACKEND_NEXT_TEST_REDIS_PORT=56472 pnpm --filter backend-next test:integration test/integration/push-registration.test.ts
node scripts/backend-contract-inventory.mjs --check
node scripts/check-shipping.mjs --base b489f358a0
```

専用Compose project `codex-push372`（PG55472・Redis56472）。共有misskey-infraは使用しない。最終検証は固定Node26.4.0・pnpm12.9.1、worktree独立node_modulesを使用。実行結果は `current-evidence.json`。最終検証では `/tmp/node-v26.4.0-linux-x64/bin` をPATHの先頭に設定した。CIは既存backend-next unit/integration自動収集へ接続する。fixture childを含むためintegration実行前のbuildが必要。

#374の外向き配送・410失効・全既読Push、#177全体、切替#139は未完了。エンドポイント検証responsibility行は送信時検査が残るためpartialを維持する。既存のPG通知保存に関する意図的差異は変更しない。

CHANGELOG候補: backend-nextでWeb Push購読の登録・参照・更新・解除を実装。

最終検証: 固定source26ケース、近傍単体65件、実HTTP/PG/Redis32件、source/history proof6件、sync5件、build/typecheck・schema/migration・inventory・shippingがPASS。広域単体の初回は旧Entity件数の期待値51により1失敗（他6139 PASS・1 SKIP）し、52へ更新した近傍再検証はPASS。binding前のroot契約は622 PASS・305 FAIL・1 SKIPで共有入力driftを検出した。binding後の広域再実行は、並列trackとのimport位置調整の前に中断した。今回の15入力はexact歴史復元・未知drift拒否を独立検証済みで、広域の最終合成検査は取りまとめ担当が所有する。

CI追補: `SwSubscription.ts` が同期後の書式整形で固定元と異なり、同期検査の失敗を後続コマンドの成功で誤ってPASSと記録していた。CIのchecks失敗を受け、同期スクリプトで固定元bytesへ戻した。同期確認を独立したprocessのexit0として再確認し、初回失敗logと誤記の訂正をreceiptへ保持した。再build・sync5件・package import1件・shippingもPASS。
