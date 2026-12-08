# ChannelMutingService

### UF-030 Cold cache can hide stored channel mutes from create/delete checks

- 本家: [`8e07cf0` ChannelMutingService.ts:134](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/ChannelMutingService.ts#L134)、同serviceのcache fetcher、`channels/mute/create.ts` / `delete.ts`。
- 内容: `isMuted` は `get` を呼び、cache missをfalseにする。保存済み行があってもcacheがcoldならcreateが重複行を挿入でき、deleteはNOT_MUTING_CHANNELになる。表にuser/channelの一意制約はない。streamの`fetch`やmute eventのrefresh後は保存済み行が見え、deleteは一致する全行を削除する。
- 影響: キャッシュ期限切れやcold processで、保存済みチャンネルミュートの再設定・解除結果が変わる。
- 新実装での扱い: 同じget/fetchの区別と保存結果を維持し、実HTTP/PG/Redisで再現した。[比較範囲](../../../../../../superpowers/compatibility/channel-mute/README.md)。修正を本家相当として黙って追加しない。
- 本家への報告: 未報告。

### UF-031 Expired-ID deletion can exceed the PostgreSQL bind parameter limit

- 本家: [`8e07cf0` ChannelMutingService.ts:186](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/ChannelMutingService.ts#L186)。
- 内容: 期限切れ行をすべて取得し、そのID配列を単一の `delete({ id: In(ids) })` へ渡す。独立レビューのTypeORM query生成probeでは65,536個のIDが65,536個のbind parameterになり、PostgreSQL protocolの上限を超える。新実装も同じ選択済みIDの削除方法を使う。実際に65,536行のbacklogを用意した比較ではなくquery生成の観測である。
- 影響: 大きな期限切れbacklogでは削除が失敗し、同じ対象が次の実行でも残る可能性がある。
- 新実装での扱い: 本家と同じ有限性を保持する。`DELETE WHERE expiresAt < cutoff RETURNING` は選択後に加わった行も消すため、snapshotと並行更新の意味が変わる。batch化も部分確定を追加するので、この有限sliceへ黙って加えない。[比較範囲](../../../../../../superpowers/compatibility/channel-mute/README.md)。
- 本家への報告: 未報告。

### UF-032 A refresh started before unmute can refill stale material after invalidation

- 本家: [`8e07cf0` ChannelMutingService.ts:204](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/ChannelMutingService.ts#L204) と [`RedisKVCache.refresh/delete`](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/misc/cache.ts#L59)。
- 内容: refreshが保存状態を取得している間にunmuteによるdeleteが完了しても、先行refreshは以前の集合を後からmemory/Redisへ格納できる。getのRedis読取も世代を検査しない。
- 影響: 解除済みチャンネルのミュートがTTLまたは次のrefreshまで残る場合がある。
- 新実装での扱い: 本家のliteral cacheと新cacheを、取得完了を遅延させる同じ入力で比較し、delete後に古い集合を再登録することを確認した。世代管理による追加の整合性保証はこの移植sliceで追加しない。
- 本家への報告: 未報告。

### UF-035 Replica lag can persist in channel mute cache

- 本家: [`8e07cf0` ChannelMutingService.ts:32](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/ChannelMutingService.ts#L32)、[`RepositoryModule.ts:433`](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/models/RepositoryModule.ts#L433)、[`postgres.ts:262`](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/postgres.ts#L262)。
- 内容: channel mute cacheのfetcherは通常Repositoryのfindであり、miRepositoryはfindを上書きしない。replication設定にread-mode指定はなく、固定版と同じTypeORM1.1.1の実SelectQueryBuilderはslave runnerを選んだ。これはDB未接続のrunner選択probeで確認した。
- 影響: replica反映前の古い集合がRedisの30分cacheへ入ると、反映後もミュート状態が古いまま参照される可能性がある。この影響はroutingと保持契約からの推論であり、このsliceでは実standbyを停止したchannelフローを測定していない。
- 新実装での扱い: 本家と同じ通常Repository routingを維持する。primary固定は鮮度契約を変えるため黙って追加しない。入力・実観測・推論の区別は比較資料の `replica-review-observation.json` に記録した。
- 本家への報告: 未報告。
