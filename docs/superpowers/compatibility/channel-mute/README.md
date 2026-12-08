# Channel mute write / expiry prerequisite (#504)

Fixed upstream: `misskey-dev/misskey` `8e07cf085adf7009583d234a208e30436f020e26`. Fork input: `85aef2b879a6676dfca4f9bb036036814464a232`. `backend-upstream/upstream-sync.json` is unchanged. This is a finite first #504 slice; #504/#187/#300/#513/#199/#114 remain open.

## Implemented boundary

Normal `POST channels/mute/create` / `delete` use the existing token/scope gate, moved/suspended checks, literal endpoint errors and source validation order. Creation handles omitted/null/zero as indefinite, rejects truthy expiry <= the clock after cache lookup, and accepts future expiry. Delete removes all matching stored rows, including cold-cache duplicates.

The process-owned channel cache uses existing internal events: `muteChannel` starts refresh; `unmuteChannel` deletes memory/Redis. It stores all saved rows, including expired rows, at `kvcache:channelMutingChannels:<userId>` (configured Redis key prefix applies), with Redis EX 1800 and memory 60000 ms; memory remains usable at equality. API checks call `get`, while normal WebSocket facts call `fetch` and retain the existing ten-second facts refresh. No extra global invalidation is introduced. Until #513 connects the production expiry caller/scheduler, expired saved rows remain in this cached material: create can keep returning `ALREADY_MUTING_CHANNEL` and WebSocket can keep suppressing channel notes after the expiry time.

`resources.channelMuting.eraseExpired(now)` selects `< now`, deletes selected IDs, then starts a refresh per affected user without waiting for refresh or publishing internal events. Null/equal/future rows remain. The caller sees SELECT/DELETE failures. Refresh failures are diagnostic after deletion and are drained on shutdown; a completed deletion is not rolled back. Source memory-before-Redis writes and the resulting stale shared-cache window on Redis failure remain. Accepted expiry work is tracked before storage starts, so resource close waits for storage and detached refresh.

## Comparison and verification

Pinned full source files live in `packages/backend-next/test/fixtures/channel-mute`. `test/helpers/channel-mute-source.ts` verifies SHA-256 before compiling literal endpoint callbacks, `RedisKVCache` / `MemoryKVCache` classes and channel expiry methods. Only repository/cache/clock/decorator/event boundaries are supplied by the harness. Unit comparison uses explicit source-method doubles; integration executes the literal expiry methods against real PG and literal cache classes against real Redis. This is not a full upstream Nest/Fastify server comparison.

- Unit: 11 literal endpoint cases, expiry clock-after-cache regression, accepted-storage/refresh shutdown regression; nearest stream tests also run.
- Actual listening HTTP / PG / Redis: credentials and scope, suspended/moved status and header, malformed/unknown input, finite/indefinite saves, duplicate/error precedence, events and TTL, cold-cache behavior, strict expiry and rerun, SELECT and post-selection DELETE failures, Redis post-delete failure, and close rejection.
- Normal WebSocket: a channel note is suppressed using a warm mute cache even after the stored row is removed independently; unmute invalidation allows the next socket to receive it. This distinguishes cached material from DB fallback.
- Literal cache comparison changes Redis independently of memory at 60000/60001 ms, so wrong memory TTL is observable.

Reproduce from the repo root with the documented dedicated test Compose project and isolated ports:

```sh
BACKEND_NEXT_TEST_DB_PORT=55484 BACKEND_NEXT_TEST_REDIS_PORT=56484 docker compose -p channel-mute-504 -f packages/backend-next/compose.test.yml up -d postgres redis
pnpm --filter backend-upstream sync:check
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/channel-mute.test.ts test/unit/stream
BACKEND_NEXT_TEST_DB_PORT=55484 BACKEND_NEXT_TEST_REDIS_PORT=56484 pnpm --filter backend-next test:integration test/integration/channel-mute.test.ts test/integration/streaming-lifecycle.test.ts
node scripts/check-shipping.mjs --base 85aef2b879a6676dfca4f9bb036036814464a232
```

Measured with Node 24.17.0, pnpm 12.9.1, PostgreSQL 18 and Redis 8. The initial normal-HTTP RED returned 404. Independent review found moved-response kind and accepted-expiry drain defects; dedicated regressions reproduced both before repair. An initial Ultracode launcher sandbox failure produced no review; the approved read-only-worker run is separate. The first CodeRabbit review covered only four tracked wiring files; it cannot certify the then-untracked implementation.

Latest measured validation for implementation `5ee2600d44ecbc259e2afe4aa85e933617a6bfc4`: build/typecheck and upstream sync PASS; channel-mute unit14 PASS plus the unchanged stream394 tests previously PASS; real channel-mute12 plus lifecycle14 tests PASS; changed-file lint/SPDX/locale PASS. No schema or migration changes. Follow-up tests add a real future-expiry POST and real-HTTP committed writes with an injected rejected publisher port.

## Remaining owners / source concern

- #504: packed `channels/mute/list` and its active-time query; Channel rendering prerequisite #502. No new list endpoint in this slice.
- #513: user-mute expiry prerequisite #417, actual system worker / five-minute scheduler / scheduler cleanup and process failure comparisons. This slice does not register a no-op scheduler.
- #300: remaining follow/block/list/user/renote cache contracts and writer proofs. This slice proves only channel-muted material and its writer.
- Fanout HTTP TL consumers are not claimed here; the current normal stream consumer is measured.
- A delayed source refresh can refill after unmute invalidation; the literal source/fork regression preserves this known race ([UF-032](../../../backend-next/upstream-findings/packages/backend/src/core/ChannelMutingService.md#uf-032-a-refresh-started-before-unmute-can-refill-stale-material-after-invalidation)). Generation guards would add a guarantee beyond this source behavior.
- The source single-DELETE ID list has a bind-parameter limit for very large backlogs; preserved as [UF-031](../../../backend-next/upstream-findings/packages/backend/src/core/ChannelMutingService.md#uf-031-expired-id-deletion-can-exceed-the-postgresql-bind-parameter-limit). The independent review observed generated query parameters, not a live backlog of that size.
- Cold `get` treats persisted mutes as absent, so create may add duplicates and delete may report NOT_MUTING until cache population. Preserved and measured; [UF-030](../../../backend-next/upstream-findings/packages/backend/src/core/ChannelMutingService.md).

Event publication and detached cache failures are recorded rather than becoming unhandled rejections after commit. This does not add replay, stronger delivery guarantees or product-release approval.

Independent review disposition: Ultracode completed two read-only workers; moved-response/drain findings reproduced and repaired, source-parity limitations are UF-031/UF-032. CodeRabbit reviewed the 16 staged code/test/plan files and found three items: moved response fixed, real TTL comparison changed to a bounded independent assertion, stale refill retained only after literal-source comparison. CodeRabbit result persistence returned EROFS; review output completed. The final exact predecessor descriptor covers nine shared paths; targeted historic/projection tests51 PASS and all nine exact digests/unknown-drift probes PASS.

The first PR CI checks run passed 7,534 unit cases and skipped one; only the composed-route expectation missed the two newly registered endpoints. The route inventory and guest checks were updated, with their exact previous bytes registered in the same finite predecessor descriptor.

## Hosted review: replica-backed cache material

The ordinary Repository read is preserved. Fixed upstream `ChannelMutingService.ts` 32–41 uses `.find`, and `RepositoryModule.ts` 433–437 supplies `db.getRepository(MiChannelMuting).extend(miRepository)`. `models/_.ts` 89–97 extends only `insertOne`; it does not override `.find`. `postgres.ts` 262–299 configures primary/slaves without a read-mode override, and the fixed package pins TypeORM 1.1.1.

A read-only probe with the actual installed TypeORM 1.1.1 constructed a replicated DataSource and obtained a real SelectQueryBuilder runner: `isReplicated: true`, `defaultRead: slave`, `actualSelectRunner: slave`; it opened no DB connection. [Observed inputs/result and reproduction](replica-review-observation.json). Replica-lag amplification through the 30-minute shared cache is an inference from that routing plus the cache's measured retention; this slice did not pause a live standby to measure that combined channel flow. A lagging replica can fill stale mute material even after a successful primary write.

`readFromPrimary` would change this fixed-source behavior, so it is not introduced as a silent compatibility fix. The previous direct DB stream reader's refresh behavior and this fixed-source cache are different; the latter is the porting target. See [UF-035](../../../backend-next/upstream-findings/packages/backend/src/core/ChannelMutingService.md#uf-035-replica-lag-can-persist-in-channel-mute-cache) and the existing [replica routing contract](../database-options/replication.md).
