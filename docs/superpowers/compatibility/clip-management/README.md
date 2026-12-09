# クリップ管理 #461

固定本家 `8e07cf085adf7009583d234a208e30436f020e26`、fork 基準 `eb98018616`。
通常 HTTP の `clips/create/update/delete/show` を、新しい Clip 業務モデル・永続化 adapter・composition へ接続する。同期 Entity は Gallery と共通の `252de171a9` 系コミットに含める。

所有者だけが更新・削除でき、非公開 clip は所有者だけが参照できる。create の非公開既定値、Role の clipLimit、空 description の null 化、update 時の description 省略でも null へ戻る本家挙動を維持する。描画は保存済みの所有者 UserLite・favorite 件数・閲覧者の favorite 有無・所有者だけの notesCount を明示した材料から生成する。ゲストには isFavorited、非所有者には notesCount を出さない。

更新通知は最初の更新で即時発行する。ウィンドウ内に追加更新があるときだけ、最終更新から3秒後に末尾を1回発行する。clip ごとに独立する。削除は timer 取消→deleted 発行→DB 削除の順を維持し、DB が削除を拒否しても発行済み通知は取り消さない。Redis payload は既存 `redisForPubsub` の host topic の `clipStream:<id>`、`{type,body:null}`。Redis 発行失敗は診断し、保存済み操作の応答を失敗へ変えない。HTTP 終了時に timer を取り消し、開始済みの発行を待つ。終了で未発行の末尾通知を強制発行する保証は追加しない。

`source-probe.mjs` は固定 Git オブジェクトから ClipService の create/update/delete/通知 timer、4 endpoint の callback/meta/paramDef、ClipEntityService.pack を直接抽出して実行する。22入力の応答・エラー・保存結果・通知に加え、4つの fake clock シナリオを記録する。Repository・UserLite・Role・event・ID・時刻は明示的な double であり、本家 full server/PG 比較ではない。新実装の単体はこの期待値と直接比較する。timer2件と共通drain2件、通常composition27件を合わせた近傍単体57件が成功した。UserLite 自体は既存 reader を利用する。sourceとの応答比較ではuserを{id}へ正規化し、実HTTPでは保存済みusernameを別途検証する。nested user全体のバイト一致や全User表示互換の再証明は行わない。

通常 listening HTTP/PG/Redis の24件では、19入力の応答と保存、scope/凍結/移行済みアカウント、割当 Role 上限、実際の Redis 通知と quiet window、削除拒否時の通知済み状態と timer 取消、終了時の timer 解放、Redis 発行拒否時の保存成功と診断、historical migration と Entity の schema 差分0を確認する。作成/更新の再読込は本家と同じ通常 Repository であり、追加ロックや replica 遅延保証は導入しない。実依存検証は replica 無効の専用 DB で行う。

```sh
BACKEND_NEXT_TEST_DB_PORT=56461 BACKEND_NEXT_TEST_REDIS_PORT=57461 BACKEND_NEXT_TEST_PUBSUB_REDIS_PORT=57462 docker compose -p tira-dec9-clip -f packages/backend-next/compose.test.yml up -d --wait postgres redis redis-pubsub
node docs/superpowers/compatibility/clip-management/source-probe.mjs --check
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/clip/management.test.ts test/unit/composition/http-app-work.test.ts test/unit/composition/http-app.test.ts
BACKEND_NEXT_TEST_DB_PORT=56461 BACKEND_NEXT_TEST_REDIS_PORT=57461 BACKEND_NEXT_TEST_PUBSUB_REDIS_PORT=57462 pnpm --filter backend-next test:integration test/integration/clip-management.test.ts
node --test scripts/clip-management-contract.test.mjs
node scripts/check-shipping.mjs --base eb98018616
BACKEND_NEXT_TEST_DB_PORT=56461 BACKEND_NEXT_TEST_REDIS_PORT=57461 BACKEND_NEXT_TEST_PUBSUB_REDIS_PORT=57462 docker compose -p tira-dec9-clip -f packages/backend-next/compose.test.yml down
```

Node 24.17.0 を使用。初回実依存実行の fixture は favorite 2名の所属と Role.description の必須値が source double と不一致で6件失敗し、fixture 修正後に23件成功し、Redis 障害検証を追加した最終実行では24件成功した。Node26 の初回試行は既存 re2 native module が Node24 ABI で構築済みだったため起動できず、Node24 へ合わせて再実行した。

所属追加/削除・favorite 更新 API は #500、一覧・所属 Note の閲覧は #501、clip WS 受信は #462/#463 に残る。ClipService 全体、親 #187/#114、本番切替の完了を示さない。共通 HTTP drain は複数 callback を保持して同時に待つよう変更し、上書きと、失敗時にも他の遅いcallbackの完了を待ってから失敗を伝播することを2件の回帰テストで検証する。

Webレビュー後の補正: 通常Redisとpubsub Redisを別サーバーにしたテストでは、旧実装の先頭通知がpubsubへ届かず失敗した。既存postingStreamの専用pubsub publisherへ接続し、PG56461 / Redis57461 / pubsub Redis57462で同じ24件を再検証しPASSを確認した。初期の同一Redisによる24件の成功は分離設定の証明には使用しない。公開clipのログイン済み非所有者ケースをaliceへ訂正しsource期待値を再生成した。createdAtはIDから復号した日時を先に検証し、購読側の受信を期限付きで待ってから通知数を比較する。既存機能の終了処理も個別登録し、各機能の完了を待ってから失敗を伝播する。
