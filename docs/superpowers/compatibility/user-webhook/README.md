# 利用者 Webhook の比較と引き継ぎ

固定本家は `8e07cf085adf7009583d234a208e30436f020e26`。根拠は [NoteCreateService](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/NoteCreateService.ts)、[UserWebhookService](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/UserWebhookService.ts)、[QueueService](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/QueueService.ts)、[processor](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/queue/processors/UserWebhookDeliverProcessorService.ts)。

作成者の note とローカル受信者の mention/reply/renote を接続する。mention は受信者視点、他は匿名 skipHide + reaction pair cache で pack する。mention/reply は各 thread mute を確認し自己宛ても許し、renote は他者のローカル原作者のみ（引用を含む）。同一受信者の mention と reply は別イベント。固定本家に削除 webhook はない。

固定本家のフック設定は初回取得時に active 行を読み、その後は host channel の `internal` envelope にある `webhookCreated` / `webhookUpdated` / `webhookDeleted` の全行で更新する。接続が続いている間のDBだけの変更は反映されない。新実装の設定通知と再取得の条件は [#735 のレビュー対応](management/README.md#735-のレビュー対応) を参照。queue は URL・secret・payload・eventId・時刻を投入時に保持し、後の無効化や削除は既存ジョブを取り消さない。secret は JSON body ではなく `X-Misskey-Hook-Secret` ヘッダーで送信し HMAC は使わない。attempts 4、HTTP backoff、成功7日/30件・失敗7日/100件、worker 64並行・毎秒64件、標準HTTP timeout 5秒。4xx（429除く）は停止、それ以外と通信失敗は通常再試行する。

**差異 W1（PR #231レビュー対応）**: 固定本家は購読再接続時にも設定cacheを保持する。通知を取り逃した無効化・削除が再起動まで反映されないため、新実装は2回目以降の`ready`でcacheを破棄し、次のenqueueでactive行を読み直す。再接続や設定通知より前に開始した取得結果は採用せず、再取得失敗時にも古い設定へ戻さない。取得中に設定通知を受けた場合の古い結果の上書きも防ぐ点は、初回取得にも適用する。初回接続と通常のcache hitは遅延取得のまま。切断中の配送や投入済みjobの取消保証を追加するものではない。単体テストで取得競合・再取得失敗、実Redis/PGで購読接続の強制切断後の無効化・削除・secret変更を検証する。

`UPSTREAM_ROOT=/path/to/fixed-upstream node docs/superpowers/compatibility/user-webhook/source-probe.mjs` は指定 repository の固定 Git object からメソッド本文を抽出実行する（作業ツリーは参照しない）。DB・queue・HTTP を doubles にした本家側だけの probe であり、新旧の完全な HTTP 比較ではない。新実装は unit と実PG/Redis・fake HTTP、および実HTTP/worker process で別途検証する。管理 API・投稿以外のイベントは #197、system webhook は #198、全投稿フローの縦断は #176 に残る。

## #299 の投入契約と結果

通常の `openUserWebhooks` から `BusinessJobProducers.enqueueWebhook` を通り、`userWebhookDeliver` に投入する。投稿4種 `note` / `reply` / `renote` / `mention` は `content.note` を、関係イベント3種 `follow` / `unfollow` / `followed` は `content.user` を保存する。`userId` は購読者、`content.user` は相手の表示用スナップショット。固定本家の [UserFollowingService](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/UserFollowingService.ts#L341) と [UserBlockingService](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/UserBlockingService.ts#L120) がこの向きで投入する。`reaction` は設定値に含まれ、型付きの7種の投入契約から外れる。停止下 checker は、既存7種の保存済み payload を引き継ぎ、`reaction` および payload の種類が一致しない新旧の未完了ジョブを拒否する。

固定 Git オブジェクトの `enqueueUserWebhook` / `userWebhookDeliver` / 配送 `process` を doubles で実行し、follow が 204 で完了、unfollow が 429 で再試行対象、followed が 400 で初回から永久失敗となることを比較した。各試行の `latestSentAt` と `latestStatus` も比較した。[固定 queue 観測](../queue-handoff/observations.json) の17 fixture を再採取して照合し、保存済み7種を実 Redis 上の read-only 引継ぎと worker 配送で回帰確認した。

新規7種は、PG の active 購読者を通じて Redis に投入し、固定 fixture の payload とオプションに照合した。時計・UUID・テスト用フック設定を実値へ差し替え、UUID の形式と一意性を確認した。設定更新後も投入時の URL・秘密ヘッダー・本文を受信した。unfollow の実 BullMQ delayed と backoff を確認してテスト上の時刻待ちだけを `promote()` で短縮し、同じジョブ・eventId で成功と2回目の PG 更新を観測した。followed の400は一度だけ送信され、failed と400の記録が残った。既存の再試行時刻到来の観測は [queue handoff](../queue-handoff/README.md#実redis業務handlerとprocessの検証) を参照する。

Node 26.13.1 / pnpm 12.9.1 で upstream 同期検査、依存順 build/typecheck、単体97件（8ファイル）、専用 PG/Redis の結合48件（5ファイル）、通常 worker/HTTP process 40件（5ファイル）が成功した。停止下比較は通常 CI 相当の保存済み fixture と、固定メソッドを再実行して本家側の BullMQ 6.3.11 で保存する mode を別実行した。後者は7 Webhook を含む10 fixture の引継ぎ1件を選択して成功した。[過去の入力を復元する差分](compatibility-predecessor.json) は既存の観測を採取時のバイト列に結び付ける。

[#443 利用者設定 CRUD](management/README.md) は通常 HTTP と保存・設定通知を接続した。[#444 テスト送信](test-delivery/README.md) は本人フックの7種テスト配送と reaction 非投入を確認した。#445 は follow 業務など実入口からの発火比較を担当する。固定本家側の観測範囲はメソッド比較で、実依存の送信検証は新バックエンドで行った。
