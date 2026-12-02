# 管理用招待コード（#543）

固定本家 `8e07cf085adf7009583d234a208e30436f020e26` の `admin/invite/create`・`admin/invite/list` と `createInvitation` を通常 HTTP へ接続する。親 #194 と全体 #114、登録時のコード消費は本資料の完了範囲に含めない。旧 backend の API schema は変更せず、misskey-js の再生成は対象外。

`corpus.json` の50ケースを固定 Git blob から読み出した完全な本家 endpoint と InviteCodeEntityService・IdService・招待 code generator、および実際の `miRepository.insertOne` と ModerationLogService に渡す。Nest decorator/Endpoint の登録、RoleService の権限 facts、UserLite identity、entropy/時計を明示 double とし、Repository/QueryBuilder は専用 PostgreSQL で実行する。ApiCallService の連続した gate 断片は認証済み user と token=null で実行し、source 比較は moderator/root と一般ユーザーの判定に限る。資格なし・scope・凍結・移行済みユーザーは新実装の追加 HTTP 試験で検証する。本家 full Nest HTTP と完全な UserLite の独立比較は行っていない。

新実装は通常 composition の listening HTTP、native/app token、専用 PG/Redis で同じ50ケースを直接比較する。追加2件は実認証と app scope・凍結・移行済み moderator・保存から一覧表示、および複数の非 null 利用日時のソート方向を検証する。先行 #393 の59件も独立 source 再実行と共に回帰検証する。UserLite の比較は id/username、生成 ID と code prefix のみ正規化し、作成日時、期限、code 時刻 suffix、ticket 全保存列、監査 payload を比較する。

- count 既定1・上限100、null/空期限、過去/現在/未来・offset を含む日時文字列と不正入力。過去期限を拒否しない。
- moderator は canInvite policy と通常招待上限を参照しない。作成者は認証ユーザー、作成応答の関連ユーザーは null、一覧で全作成者/利用者を表示する。
- 本家の複数作成は独立 insert を先に全開始する。途中失敗は成功行を残し、createInvitation を書かない。transaction・補償削除・retry は追加しない。新実装は開始した insert を終了時に待つ。
- ログは保存済 ticket 全列（pendingUserId を含む）を invitations に入れる。ログ保存は応答の成功と独立し、失敗を診断して停止時に待つ。新実装の失敗ケースは PG trigger による実 insert 拒否、本家 probe は repository double による拒否を使う。
- unused/used は usedBy の有無、expired は expiresAt が現在時刻より厳密に小さい条件。使用済み/期限切れは互いの排他分類ではない。並び替えの +createdAt は ID 降順、-createdAt は昇順、usedAt の null 順も本家通り。offset/limit、不正負 offset の500、既定値を比較する。

## 再実行

```sh
pnpm install --frozen-lockfile --filter backend-next...
pnpm --filter backend-next... build
BACKEND_NEXT_TEST_DB_PORT=25433 BACKEND_NEXT_TEST_REDIS_PORT=26433 docker compose -p tira-543 -f packages/backend-next/compose.test.yml up -d --wait postgres redis
TZ=Asia/Tokyo BACKEND_NEXT_TEST_DB_PORT=25433 BACKEND_NEXT_TEST_REDIS_PORT=26433 BACKEND_NEXT_UPSTREAM_PATH=/path/to/fixed-upstream pnpm --filter backend-next test:integration test/integration/admin-invites.test.ts test/integration/invites.test.ts
pnpm --filter backend-next test test/unit/invite test/unit/composition/http-app.test.ts
BACKEND_NEXT_UPSTREAM_PATH=/path/to/fixed-upstream node --test scripts/admin-invites-contract.test.mjs scripts/invites-contract.test.mjs
```

通常 CI は記録済み observations を使い、新しい integration/unit/contract test を既存 glob で検出する。source を指定すると全観測を再実行し記録との一致を検査する。意図的に corpus/probe を変えるときだけ `ADMIN_INVITES_WRITE_OBSERVATIONS=1` で再記録する。`verification.json` が測定入力と生ログを固定する。初回の probe の権限 double 漏れと、その後の監査失敗注入漏れを含む失敗ログも保持し、最終成功とは分ける。既存の #393 ほかの receipt は変更せず、`component.json` が有限な差分だけを投影する。


## R2: packMany の作成後ユーザー読取

独立レビューで、R1 の作成応答は null 関連ユーザーの形だけを合わせ、packMany の先行 UserLite 読取を省略していたことが分かった。#543 のみ、保存と非待機ログ開始の後に loadUsers を待ち、作成時は取得結果を DTO へ表示しないよう修正した。source UserEntityService double と新実装の実 Repository 読取に故障を注入し、500 応答でも2件の ticket と createInvitation が残ることを比較する。成功時の null DTO も既存ケースで確認する。#393 の別の pack 呼出経路は変更しない。R1 の receipt と全入力の元バイト列は archive に残し、R2 の新入力と実測を現在の receipt に記録する。

`with-favorites.json` は #654 と組み合わせた route expectation に対する管理招待2入口の追加だけを記録する。元の favorites / admin-invite の証跡を変更せず、未記録の変更を投影で消さない。


## R3: 外部レビュー後の比較精度と再現性

日時解釈の環境差を避けるため、この比較の HTTP テストと source probe を Asia/Tokyo に固定する。製品の Date.parse とタイムゾーンなし入力は変更しない。usedAt ソートでは SQL が保証しない同値行だけを比較時に ID 順へ揃え、異なる時刻の群順と null の位置は保持する。source の保存観測は取得順をそのまま残す。

生成 ticket は保存済み行の ID 昇順から実行内の個別ラベルを作り、ID と code の対応を応答・保存・監査で共用する。監査の逆順・重複・別 ticket の code を混ぜる変異が比較で見えることを単体試験する。入力不正は固定 Endpoint.exec の schema 拒否を実行し、INVALID_PARAM の code/id/message/kind/info を比較する。R2 の receipt と全入力元バイト列も archive に保存する。


## R4: 空白パスと usedAt の両方向

probe の起動引数と本資料の契約テストの checkout 既定値は fileURLToPath で OS パスへ変換する。空白を含む実 checkout から、外側 TZ=UTC と固定本家を指定して通常 HTTP/PG 比較を実行する。

コーパスに異なる非 null の利用日時と同日時の使用済み行を追加し、null 群も残す。実 HTTP の昇順・降順と固定 source の配列を比較し、同値群内の順序だけを許容したまま、時刻群の方向を逆にすると一致しないことを確認する。SQL の並び替えは変更しない。R3 receipt と元入力は archive に保存する。
