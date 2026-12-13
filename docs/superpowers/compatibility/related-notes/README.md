# 関連ノート HTTP（#484）

[#183](https://github.com/tiramiss-community/tiramiss/issues/183) の関連参照 4 API を通常 HTTP の POST に接続した。比較元は Misskey `8e07cf085adf7009583d234a208e30436f020e26`。測定入力・件数は [evidence.json](evidence.json) に記録した。

| API | 選択とページング |
| --- | --- |
| `notes/children` | 直接返信、または本文・添付・投票のある対象への引用を選ぶ。本文のない CW だけの引用や純粋な Renote は除く。両条件を満たす投稿は 1 回返す。 |
| `notes/conversation` | 対象の返信先から祖先へ、近い順で `offset` を飛ばし `limit` 件まで返す。祖先が削除されていればそこで終了する。 |
| `notes/replies` | 対象の直接返信を選ぶ。 |
| `notes/renotes` | 対象を参照する純粋な Renote と引用を選ぶ。 |

children・replies・renotes は排他的な ID・日付カーソルを使う。ID が指定された場合は日付に優先する。since のみで昇順、それ以外で降順にし、絞り込み後に `limit` を適用する。日付から生成される ID の同一ミリ秒内の順序は generator の接尾辞に依存するため、日付の実測は保存済み ID の時刻からずらして行った。

children・replies・renotes は候補の可視性を判定し、候補と直接参照先の凍結・サーバーの blocked hosts を適用する。認証済みの場合は候補側と引用元側それぞれの作者・返信先作者・引用元作者に対し、ユーザー mute、インスタンス mute、相手からの block を適用する。期限切れ mute 行も削除されるまでは対象。閲覧者自身からの block、Renote mute、channel mute は候補を除外しない。channel、`localOnly`、ゲスト UGC 設定 `local` でも固定本家と同じ候補を選ぶ。conversation の祖先はこの SQL フィルターを通さず、描画時に本文・添付・投票などを隠す。ほかの 3 API でも、選択を通過した行やネスト先には投稿描画時の可視性が適用される。

対象そのものへの可視性判定は 4 API のいずれにも設けられていない。children・replies は対象が未知でも照会を行い、削除済みの ID が保存されている場合は候補を返し、参照先は `null` になる。conversation・renotes は対象の不存在をそれぞれ異なる ID の `NO_SUCH_NOTE` として 400 で返す。ゲスト UGC が `none` の conversation は対象の検索前に空配列を返す。renotes は同条件でも対象の存在を確認する。

投稿描画は #483 と同じ D7 を使い、各ルートごとに 64 階層・256 Note の参照上限を適用する。超過するとページ全体が 500 になる。固定側で返る 65 階層が新実装では 500 になることと、ページ全体で 256 Note を超えても各参照が上限内のときは 100 件とも返ることを実測した。会話の祖先選択は 100 件の取得と 64 件を超えるオフセットを許容する。選択中に同じ投稿へ戻る循環は 500 にする。固定本家は有限の `limit` でも循環内の同じ投稿を繰り返すことを比較した。

## 比較条件

専用 PostgreSQL を migrate し、同じ行に対して loopback で待ち受ける 2 つの HTTP アプリへリクエストした。新実装は通常の Hono composition、固定側は [fixture](../../../../packages/backend-next/test/fixtures/related-notes/manifest.json) のバイト列を SHA-256 で照合して endpoint class、GetterService、QueryService、NoteEntityService の処理を実行する。固定側の HTTP アダプターは実 PG の native token 行を参照する。共通入力バリデーターを接続し、認証失敗・入力失敗・内部失敗は status と code、対象不存在は応答本文を比較する。

成功時は順序、本文、CW、添付 ID、投票、可視性、channel ID、localOnly、返信と Renote の参照を射影して照合した。固定側のユーザー・添付 packer、絵文字、reaction buffering、follow cache、loader の依存はアダプターで、Nest/Fastify 全体と独立サーバー間でのキャッシュ鮮度、共通 HTTP エラーの全詳細、関連画像や絵文字とリアクションの完全な JSON は未測定。固定本家の active-users chart は #200 の範囲。投稿作成や AP remote Note 取得はそれぞれの既存担当で追跡する。

## 再実行

専用 Compose で PostgreSQL・Redis を開始し、並行実行時は README 記載の環境変数でそれぞれのポートを割り当てる。

```sh
pnpm --filter backend-next... build
pnpm --filter backend-next typecheck
pnpm --filter backend-next test test/unit/composition/http-app.test.ts test/unit/note/read-plan.test.ts test/unit/note/show-note.test.ts
pnpm --filter backend-next test:integration test/integration/related-notes.test.ts test/integration/public-timelines.test.ts test/integration/note-show.test.ts
node scripts/check-shipping.mjs
```

最終の build・型検査・shipping、単体 3 ファイル 35 件、結合 3 ファイル 52 件が PASS。新規結合 15 件は成功時の照合 80 回、失敗時の照合 26 回、既知差異 2 回を含む。PG driver の既存 deprecation warning を観測した。

初回結合は fixture の token が固定長を超えたためセットアップで停止した。token 修正後は、同一時刻の ID 接尾辞が実装ごとに異なる 2 ケースと、削除後も参照 ID が残る場合の明示期待値 1 ケースが失敗した。fixture と期待値を修正し、新規 15 件に既存 37 件を加えた最終実行を別に記録した。固定ソースの GetterService 末尾の空行は SHA-256 照合のため保持している。

## 独立レビュー後の再測定

[再測定の入力と結果](review-evidence.json) を固定した。初回の [測定記録](evidence.json) はその実行時点のものとして保存している。

- リアクションのバッファを取得する対象は、固定本家の `packMany` と同じくルート行か、JOIN で取得した純粋 Renote の参照先になる。引用だけを返すページでは引用元の保存済みリアクション数を描画し、バッファと `myReaction` は表示しない。同じページに純粋 Renote がある場合は引用元が取得対象に入り、両行の引用元に同じ情報を描画する。JOIN のない会話では純粋 Renote の祖先もルートとして扱う。
- 閲覧者のリアクションはバッファ内のペアを保存済みペアより優先し、ペアで判断できない場合に PostgreSQL を読みに行く。ペアだけで判断できる応答は、リアクションの PostgreSQL 読み取りに故障を注入しても成功した。読み取りが必要になると両側が 500 を返した。
- children・replies・renotes の JOIN 済み投稿とルート作者のスナップショットを保持する。参照先作者の ID 読み直しが成功した場合はその結果を優先する。選択直後に返信先と Renote 先を削除し、ルート作者の名前とサインイン必須設定を更新する処理を各入口で挟んでも、両側が選択時の応答を返した。#305 の一覧と同じ材料取得を使用している。
- 固定側は同じ Redis 上でハッシュ検証済みの `ReactionsBufferingService` を実行した。リアクション変換はテストの絵文字をそのまま返すアダプターで、カスタム絵文字や旧形式の変換は今回の射影に含めていない。

修正前の2件は、引用元に `myReaction` が余分に表示され、バッファ有効時はリアクション数も固定本家と異なっていた。修正後は build・型検査・shipping、単体35件、結合74件が PASS。結合74件には新規の関連ノート21件と、固定本家を実行する #305 の一覧16件を含む。関連ノートの照合は成功94件、同じ失敗27件、既知差異2件。固定本家の一覧測定のため、結合の再実行時は `BACKEND_NEXT_UPSTREAM_PATH` に固定 Git オブジェクトを含む作業木を指定し、`test/integration/notes-list.test.ts` を加える。

### 多段参照の同時更新に関する制限

#305 と共有する一覧の読み取り処理は、同じページに現れる投稿を ID ごとに保持する。独立レビューでは、同じ X を一方の投稿が直接引用し、もう一方が別の投稿を経て間接的に引用する場合を、固定本家と新実装の描画メソッドで比較した。選択直後に X が削除されると、直接の引用には両方とも選択時の X が残る。二段先は固定本家が再取得して `null` を返し、新実装は同じページで既に取得した X を返す。この組み合わせは上記の HTTP 比較件数に含まない。多段参照の同時更新は共通の一覧描画に残る差異である。
