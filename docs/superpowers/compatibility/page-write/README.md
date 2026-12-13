# #340 Page の作成・更新・削除

通常 HTTP の `pages/create`・`pages/update`・`pages/delete` と `Note.pageCount` を対象とする。固定本家は `8e07cf085adf7009583d234a208e30436f020e26`。依存する Page 表示は #293 の既存 pack を利用し、作成直後の応答と `pages/show` を ID・ユーザー名/ページ名の双方で照合した。既存の Page・Note・Drive・監査テーブルを使う。

- 作成は所有者の eye-catching 画像を検査し、同じ所有者で名前の重複を2回調べる。公開 Page を保存した後、別の書き込みで参照 Note の件数を加算し、ゲスト視点で pack する。件数更新に失敗したときは HTTP 500 となり、保存済み Page が残る。一方が1回目と2回目の照会の間に確定すると、待っていた作成は HTTP 400 / `NAME_ALREADY_EXISTS` になる。両方が照会を通過して INSERT で競合すると、一意制約で片方が HTTP 500 になり、勝った作成だけが件数を更新する。
- 更新は `FOR NO KEY UPDATE` で Page を取得し、所有者だけが更新できる。省略した値は保存済みの値を保持し、説明と eye-catching 画像には明示的な null を保存できる。保存と件数差分は同じトランザクションで扱う。
- 件数集計はトップレベルと section の子孫にある `type: 'note'` の文字列 ID を集合化する。同じ参照を繰り返しても一件として扱い、更新では取り除いた ID を減算し、新たに参照した ID を加算する。存在しない Note ID は保存できる。
- 削除は `FOR UPDATE` で取得し、所有者・モデレーターが削除できる。モデレーターが他人の Page を削除したときは `deletePage` に実行者、所有者 ID・ユーザー名、削除時の Page スナップショットを保存する。所有者本人の削除で監査は作らない。

## 固定本家との差

モデレーター削除の監査書き込みを削除・件数更新と同じ PostgreSQL トランザクションで待つ。固定本家は別接続で監査を開始して応答と確定を待たない。件数更新が失敗すると固定本家だけが削除ログを残し、監査保存だけが失敗すると固定本家は削除と件数更新を確定する。新実装は両方の障害で Page と件数を保持し、HTTP 500 を返す。 [UF-002](../../../backend-next/upstream-findings/packages/backend/src/core/PageService.md#uf-002-ページ削除がロールバックしても削除ログが残る)

作成後に保存済みの Page を取得する箇所は、#667 と同様に primary を使う。固定本家の通常 Repository では、replica に未反映の間に再取得すると Page の挿入は確定済みでも HTTP 500 となり、Note 件数の更新には進まない場合がある。比較は単一 primary の PostgreSQL で実施した。replica 遅延時の差は固定ソースと既存の primary 読取方針から確認した。 [固定本家の `insertOne`](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/models/_.ts#L93-L97) · [#667 の読取方針](../flash/README.md#pr-667-review-保存直後の-primary-読取と-probe-検証)

更新・削除で使うロールは backend-next の現在のロール材料を評価する。Rate limit は既存の共通 Redis limiter へ接続する。

作成が Page を保存した後、その再取得より先に更新が別接続で確定すると、固定本家と現行実装は更新後の参照集合を作成分として加算する。競合試験では Note A=3、B=1 から A=2、B=3 となり、作成応答と保存後の Page はどちらも B を参照した。 [UF-043](../../../backend-next/upstream-findings/packages/backend/src/core/PageService.md#uf-043-作成と更新が競合するとノート参照件数がずれる)

## 検証範囲

[corpus.json](corpus.json) の26ケース、実ロック競合3件、実照会間の競合1件、INSERT と再取得の間に起きる競合1件を固定本家の [PageService.ts](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/PageService.ts)、ModerationLogService と3 endpoint で実行した。[source probe](source-probe.mjs) は専用 PostgreSQL の実データを使い、同じ固定版から同期された Entity を使用する。Endpoint 登録、ロール・ID・作成 pack は明示的に代入し、監査の非待機 Promise は状態採取前に観測する。固定本家の通常 Nest HTTP 全体・cache 鮮度は比較範囲外。固定本家の参照元 hash・各ケースの応答と PG 状態は [observations.json](observations.json) を参照。

実ロックで更新→更新、更新→削除、同一所有者の同名 INSERT を競合させる。照会間の競合では、一方の最初の照会が実 DB で空を返した直後に処理を一時停止し、もう一方の作成を完了させてから次の照会を再開する。新実装では count 更新が待機中の Page の可視性、作成・閲覧・更新・削除、API 権限、凍結・移行済み、Redis の作成枠・更新枠の上限と `Retry-After`、既存 migration と schema も通常のリスニング HTTP と実 DB で検査する。監査の成功・失敗観測は #550 の照合に利用できる。比較対象は Page CRUD 範囲で、親 #191 の残作業は #422・#427 など各担当の Issue を参照。

専用 PostgreSQL / Redis で、ビルド済みの backend-next と固定 Git オブジェクトを含む checkout を使う。

```sh
pnpm --filter backend-next... build
BACKEND_NEXT_UPSTREAM_PATH="$PWD" pnpm --filter backend-next test:integration test/integration/page-write.test.ts
```

[検証記録](verification.json) に比較入力の SHA-256 と最終ログを収録した。初回の実 HTTP 試験は Drive file fixture の必須列不足で開始できず、次の実行では fixture の read token が16文字で native token として扱われた。fixture を修正し、3競合・Redis 枠を追加した初回の Page 3 suite 119件と近傍単体44件が通過した。初回の入力と結果は `890a78c2f0` と [初回の検証記録](verification-r1.json) を参照。初回レビュー修正では照会間の競合を追加し、固定本家30件、Page 3 suite 120件、近傍単体44件を確認した。 [初回レビュー後の検証記録](verification-r2.json)

PR #744 の再検証では、固定本家31件、Page 3 suite 121件と近傍単体44件が通過した。空白を含むディレクトリから固定本家 probe と通常 HTTP の Page 36件を実行した。
