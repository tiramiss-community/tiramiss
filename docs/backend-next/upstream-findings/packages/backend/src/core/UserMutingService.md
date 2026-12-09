# UserMutingService / UserRenoteMutingService

### UF-036 A previous refresh can overwrite the result of unmute

- 本家: [`8e07cf0` UserMutingService.ts](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/UserMutingService.ts)、[`UserRenoteMutingService.ts`](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/UserRenoteMutingService.ts)、[`RedisKVCache.refresh`](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/misc/cache.ts)。
- 内容: mute時に開始したreadが遅れ、unmute後の空集合refreshが先に完了すると、古いmute集合を後からmemory/Redisへ再登録できる。normalは非待機、renoteは待機だが、並行request間の順序保証はどちらにもない。
- 影響: 解除済みユーザーが、次のrefresh/期限までミュート対象に残る場合がある。
- 新実装での扱い: literal本家cacheと新cacheへ同じ遅延入力を渡し、後発refreshの空集合が先発の古い集合に上書きされることを比較した。世代管理は本家以上の保証を追加するため、この移植では追加しない。チャンネル版UF-032と同種。[比較範囲](../../../../../../superpowers/compatibility/user-mute/README.md)。
- 本家への報告: 未報告。

### UF-037 Replica lag can populate the user/renote mute cache

- 本家: [`8e07cf0` CacheService.ts:72](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/core/CacheService.ts#L72)、同serviceのrenoteMutings fetcher、[`RepositoryModule.ts`](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/models/RepositoryModule.ts)、[`postgres.ts:262`](https://github.com/misskey-dev/misskey/blob/8e07cf085adf7009583d234a208e30436f020e26/packages/backend/src/postgres.ts#L262)。
- 内容: 両fetcherは通常Repositoryのfindであり、書込後もprimary固定をしない。本家と同じTypeORM1.1.1はreplication設定のSELECTでslave runnerを選択する。
- 影響: replica反映前の古い集合をRedis30分cacheに保持する可能性がある。この影響はroutingと保持契約からの推論であり、実standbyを遅延させたmuteフローの測定ではない。
- 新実装での扱い: 同じ通常Repository routingを維持する。DB未接続の実runner選択と、その限界を `user-mute/replica-review-observation.json` に記録した。primary固定は本家との鮮度契約を変えるため黙って追加しない。チャンネル版UF-035と同種。
- 本家への報告: 未報告。
