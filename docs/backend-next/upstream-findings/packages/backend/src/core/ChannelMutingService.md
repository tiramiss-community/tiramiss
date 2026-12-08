# ChannelMutingService

### UF-030 Cold cache can hide stored channel mutes from create/delete checks

- 本家: [`8e07cf0` ChannelMutingService.ts:134](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/ChannelMutingService.ts#L134)、同serviceのcache fetcher、`channels/mute/create.ts` / `delete.ts`。
- 内容: `isMuted` は `get` を呼び、cache missをfalseにする。保存済み行があってもcacheがcoldならcreateが重複行を挿入でき、deleteはNOT_MUTING_CHANNELになる。表にuser/channelの一意制約はない。streamの`fetch`やmute eventのrefresh後は保存済み行が見え、deleteは一致する全行を削除する。
- 影響: キャッシュ期限切れやcold processで、保存済みチャンネルミュートの再設定・解除結果が変わる。
- 新実装での扱い: 同じget/fetchの区別と保存結果を維持し、実HTTP/PG/Redisで再現した。[比較範囲](../../../../../../superpowers/compatibility/channel-mute/README.md)。修正を本家相当として黙って追加しない。
- 本家への報告: 未報告。
