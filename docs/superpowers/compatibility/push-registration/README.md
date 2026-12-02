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

専用Compose project `codex-push372`（PG55472・Redis56472）。共有misskey-infraは使用しない。Node26.13.1・pnpm12.9.1、worktree独立node_modulesを使用。実行結果は `current-evidence.json`。CIは既存backend-next unit/integration自動収集へ接続する。fixture childを含むためintegration実行前のbuildが必要。

#374の外向き配送・410失効・全既読Push、#177全体、切替#139は未完了。エンドポイント検証responsibility行は送信時検査が残るためpartialを維持する。既存のPG通知保存に関する意図的差異は変更しない。

CHANGELOG候補: backend-nextでWeb Push購読の登録・参照・更新・解除を実装。
