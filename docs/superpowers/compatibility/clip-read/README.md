# Clip の一覧と Note 閲覧 #501

固定本家は `8e07cf085adf7009583d234a208e30436f020e26`、fork 基準は `5c3943e075`。#187 の子 #501 で通常 HTTP の5入口を接続する。

| 入口 | 継承した契約 |
| --- | --- |
| `clips/list` | `read:account`。本人の公開・非公開 Clip を返す。 |
| `clips/my-favorites` | `read:clip-favorite`。保存済み favorite を全件返す。後から非公開になった Clip も残る。 |
| `clips/notes` | ゲスト可、アプリトークンには `read:account`。非公開 Clip は所有者だけが閲覧できる。対象 Clip の不存在と閲覧不可は同じ `NO_SUCH_CLIP`。 |
| `notes/clips` | ゲスト可。対象 Note の存在を確認し、公開 Clip だけを返す。参照元 Note の公開範囲や閲覧者のミュートはこの入口で判定しない。 |
| `users/clips` | ゲスト可。本人の呼び出しでも公開 Clip だけを返す。未知 User は空配列。 |

`clips/list`、`clips/notes`、`users/clips` の既定 limit は10、範囲は1–100。ID/日時は排他的で、ID を1つでも指定すると日時より優先する。since のみは昇順、それ以外は降順。favorite と Note から引く Clip 一覧の並び順は SQL で指定されていない。Clip の `isFavorited` は認証時、`notesCount` は所有者にだけ出し、件数は現在の関連行から求める。

`clips/notes` では Note 選択時に公開範囲、ブロック済みホスト、閲覧者のユーザー/インスタンス mute、作者側からの block を適用する。mute と block は引用先の関連作者にも適用する。凍結作者の投稿とその返信・引用を取得できる本家の例外を保持する。ゲストの UGC 設定が `none` なら空配列を返す。固定本家の `local` 設定はこの入口の候補抽出でホストを制限しない。search は text/CW を大文字小文字を区別せず照合し、SQL wildcard をエスケープする。本家では複数語が同一の TypeORM プレースホルダに入り最後の語が有効になる。半角スペースで分割するためタブは検索語の一部となり、空白だけの検索は text/CW のいずれかが NULL 以外の行に一致する。

## 検証

`test/fixtures/clip-read/manifest.json` は5つの endpoint、QueryService、GetterService、ClipEntityService と SQL LIKE エスケープを固定本家へ結び付ける。ルートの契約テストで fixture と固定 Git object をバイト比較する。HTTP/PG テストでは本家 endpoint callback・QueryService・Clip packer を専用の HTTP ハーネスに載せ、製品の通常 HTTP と同じ PostgreSQL の行に対して実行する。本家側の UserLite は ID、本家側の Note packer は Note ID を返す double。Clip の外側の JSON と Note の候補・順序を比較し、実製品側では別に認証・scope、UserLite の閲覧者別ロールバッジ、返信・引用の描画と反応を確認する。

本家のフルサーバー、全 UserLite/Note フィールド、キャッシュ鮮度と障害時の内部診断はこの比較の範囲外。Note 描画は既存の D7 参照上限と循環対策を利用する。Clip 更新と Clip stream はそれぞれ既存の #461/#500 と #462 の範囲。#187 の残機能と #114 は引き続き追跡する。

Node.js 26.4.0 と pnpm 12.9.1 で、固定本家と製品の listening HTTP/PG 比較13件、近傍5ファイルの別実行103件、近傍単体102件、契約23件、型検査、台帳検査、shipping は PASS。近傍実行は Clip 管理・所属、関連 Note、公開タイムラインを含む。最初の比較で test token の長さと Role の必須列が不足し、source 側の UserLite double が Promise を返していなかった。fixture を修正し、最終比較に101件のお気に入りと Clip 削除後の関連行も含めた。

```sh
export BACKEND_NEXT_TEST_DB_PORT=15501 BACKEND_NEXT_TEST_REDIS_PORT=16501 BACKEND_NEXT_TEST_PUBSUB_REDIS_PORT=16511
docker compose -p tira-760-501 -f packages/backend-next/compose.test.yml up -d --wait postgres redis redis-pubsub
pnpm --filter backend-next test:integration test/integration/clip-read.test.ts test/integration/clip-membership.test.ts test/integration/clip-management.test.ts test/integration/related-notes.test.ts test/integration/public-timelines.test.ts
pnpm --filter backend-next test test/unit/clip/management.test.ts test/unit/clip/membership.test.ts test/unit/note/render-note.test.ts test/unit/composition/http-app.test.ts test/unit/composition/http-app-work.test.ts
pnpm --filter backend-next typecheck
node --test scripts/clip-read-contract.test.mjs scripts/clip-management-contract.test.mjs scripts/clip-membership-contract.test.mjs scripts/backend-contract-inventory.test.mjs scripts/notes-pagination-contract.test.mjs
node scripts/backend-contract-inventory.mjs --check
node scripts/check-shipping.mjs --base 5c3943e075
docker compose -p tira-760-501 -f packages/backend-next/compose.test.yml down
```

`predecessor.json` は既存変更ファイルの完全一致する差分を記録し、過去の契約比較へその時点のファイルを渡す。固定本家 fixture は空行も含めて source ファイルのバイト列を保持する。

PR #761 のレビュー追補で、Clip 閲覧の3型を `MiClipPage`、`MiClipNotePage`、`MiClipReadPorts` に改名した。変更した2モジュールで TypeScript が生成する JavaScript は改名前とバイト単位で一致した。型検査、近傍単体102件、契約23件、台帳検査を再実行し、すべて PASS。HTTP/PG の件数は実装時の記録。
