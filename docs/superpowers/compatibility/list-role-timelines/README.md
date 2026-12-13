# リスト・Role タイムライン（#492）

通常 HTTP の `notes/user-list-timeline` と `roles/notes` を接続した。いずれも `read:account` の認証が必要。比較元は Misskey `8e07cf085adf7009583d234a208e30436f020e26`。

| 経路 | 候補・順序 |
| --- | --- |
| リスト DB | リスト所有者に限定。登録済みメンバーの非 channel Note を対象に、自己返信、閲覧者への返信、メンバーの `withReplies` を適用する。公開範囲、mute・block、Renote と添付指定で絞り込んでから件数を制限する。 |
| リスト fanout | 既存 producer の通常／添付用リストを読む。欠落や重複を除き、`allowPartial` と Meta の DB fallback 設定で不足時の動作を決める。三種の `include*Renotes` は本家と同じく DB 経路で適用する。保存済み候補の不可視本文は描画時に隠す。 |
| Role | 公開 Role のうち探索可能なものが対象。Redis は通常の fanout 設定に関わらず読み、絞り込み前に候補 ID を制限する。欠落・非公開・mute 等で抜けた候補は補充せず、取得できた Note を降順で返す。公開済みで探索不可の Role は空、非公開と未知の Role は `NO_SUCH_ROLE`。 |

両 API とも ID 優先は上限・下限ごとに適用し、境界は排他的。同じミリ秒の Note も生成した ID の全桁で比較する。since のみの Role は Redis で昇順の先頭を選び、その範囲を降順で返す。Redis コマンド失敗時は両側とも失敗し、新 HTTP の `INTERNAL_ERROR` の内部診断は固定本家と異なる。DB への縮退は起きない。リストの `active-users.read` は集計の担当 #200 に残る。Meta と関係キャッシュの多重プロセスでの鮮度は #217、リスト管理・Role 管理・WS は各担当に残る。

固定本家の endpoint は [fixture](../../../../packages/backend-next/test/fixtures/list-role-timelines/manifest.json) の SHA-256 を確認して実行する。公開タイムラインで使用した固定 QueryService、ChannelMutingService、FanoutTimelineService と、その PG・Redis への接続を再利用する。Note 本文・不可視・返信と Renote の代表項目、閲覧者リアクションは既存 related-notes の固定 NoteEntityService と比較する。固定側は User や絵文字等の明示 double を使用し、認証・HTTP envelope は新実装の listening HTTP と実トークンで確認する。Node の通常テスト fixture でハンドラを比較し、Nest/Fastify 全体やパック済みフィールド全件の比較は範囲外。新実装の描画はルートごとの D7 上限に従う。

通常の `notes/create` から既存 producer が書き込んだ ID を読み返し、通常リストの Meta 上限と Role の 1,000 件上限を確認した。最近 ID の 10% trim と古い ID の tail 判定は既存単体テストの対象で、読取り側の Role 上限と区別する。Meta 設定の管理用公開入口は別担当。

専用 PostgreSQL 18（PGroonga 対応）と Redis を起動して実行する。並行作業では専用 Compose 名と DB・Redis port を使う。

```sh
pnpm --filter backend-upstream sync:check
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/composition/http-app.test.ts test/unit/note/timeline-plan.test.ts test/unit/note/timeline-cache.test.ts test/unit/note/read-plan.test.ts
pnpm --filter backend-next test:integration test/integration/list-role-timelines.test.ts test/integration/public-timelines.test.ts test/integration/note-role-timelines.test.ts test/integration/note-timelines.test.ts
node scripts/check-shipping.mjs
```

結果と入力 SHA-256 は [evidence.json](evidence.json) に記録する。
