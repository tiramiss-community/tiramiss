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
