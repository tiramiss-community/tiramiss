# User mute writes and cached stream material (#417 / first #300 slice)

Fixed upstream: `misskey-dev/misskey` `8e07cf085adf7009583d234a208e30436f020e26`. Fork input: `eb980186164e61f0319d87ecb913a495656f3565`. The Git parent and finite predecessor descriptor preserve this input; `backend-upstream/upstream-sync.json` is unchanged. #300/#182/#217/#114 remain open.

## Implemented boundary

Normal authenticated `POST mute/create`, `mute/delete`, `renote-mute/create`, `renote-mute/delete` use `write:mutes`, existing token validation, source UUIDs and validation order. Create quotas use separate `<kind>/create` keys (20/hour, role rate factor, production only); guest IP quotas run before credential rejection when enabled. Suspension precedes the create-only moved prohibition, which precedes scope and input. Moved users may delete. Self precedes unknown target, followed by persisted duplicate/missing state checks; the endpoint checks persisted rows directly even with a cold cache.

Only normal mute creation reads `expiresAt`. Omitted/null/zero means indefinite; truthy past/equal values return success without storing after the duplicate check; future values are saved. Renote input ignores extra `expiresAt`. Saved expired rows remain effective until the expiry caller removes them. `resources.userMuting.eraseExpired(now)` selects strictly older normal mutes, deletes the selected IDs and starts one refresh per affected muter; it does not register a scheduler. #513 owns the system worker/five-minute schedule. Delete/storage failure prevents refresh; ordinary retry is left to the next request/caller, without an automatic replay.

Process-owned `userMutings` and `renoteMutings` caches use the existing prefixed `kvcache:<name>:<userId>` Redis keys, set encoding, EX1800, memory lifetime60000ms including equality, and the source180000ms memory GC. The cache fetcher reads all stored mute rows; it does not filter expiration. API writes refresh the same process cache used by normal WebSocket facts. Existing facts refresh every ten seconds; no new immediate stream invalidation is added. Normal mute refresh is detached and diagnosed/drained. Renote refresh is awaited, including a Redis error after the row is already saved/deleted, matching the fixed source. Memory is set before Redis, so a failed shared write can still change local material. Other processes can keep their warm material until memory TTL, as upstream does; no new pubsub mute event or global coherence guarantee is introduced.

Existing posting/notification database readers remain connected and observe saved mutes. They are separately exercised as a regression; this slice does not replace every relation read with Redis.

## Comparison and measured verification

Six exact upstream files are in `packages/backend-next/test/fixtures/user-mute`, with original paths/full SHA and SHA256 in `manifest.json`. The helper verifies hashes before compiling literal endpoint callbacks and `UserMutingService`/`UserRenoteMutingService` methods. Endpoint comparison covers 32 finite scenarios across all four endpoints: new/self/unknown/existing and past/equal/zero/future. Repository, actor, clock and service ports are explicit doubles for that comparison. The existing pinned `misc/cache.ts` fixture executes literal `RedisKVCache`/`MemoryKVCache` for cold fetch, refresh, delete, 60000/60001ms and write-failure memory behavior. Its namespace differs only inside that unit harness; actual Redis tests independently check both production key names and TTLs.

The literal source services execute insert/unmute against the same dedicated PostgreSQL as the new adapter. Listening HTTP tests cover scope, self/unknown, persisted rows, errors, expiration/no-op, duplicate, subsequent cache/stream facts and notification reception, strict expiry, storage failure and retry. Normal WS tests independently remove stored rows after API refresh and still suppress notes from the warm cache; refreshing the empty set then lets a fresh socket receive them. These are actual pubsub/listening WS checks, rather than direct policy calls. A separate app with actual Redis production quotas verifies 20 accepted creates then429, independent mute/renote keys, no create quota on delete, and the guest-IP key. Production quota calls use Hono requests, not another listening socket.

Current measured results with Node24.20.0, pnpm12.9.1, PostgreSQL18 and Redis8:

- PASS: source/cache/stream/composition near-unit suite, 15files / 460tests, then the additional source-race cache regression 5/5 (461 near-unit cases in total; separate executions).
- PASS: new actual-dependency suite, 9tests; existing notification and streaming-lifecycle suites, 28tests (separate earlier run).
- PASS: inventory generation/check and finite predecessor/unknown-drift tests; backend-upstream sync check/build; backend-next build and source/test typecheck; changed-file lint, SPDX, locale safety.
- Independent review: 22-file snapshot SHA256 `23918e723c1323f87cffa1d573c30e1099e82d4405a13ebf3ff4e839ad6ae3e9`, no corrective findings. It checked six exact source fixtures, all32 endpoint cases, cache/WS wiring and drain. Production quota regression and formatting were finalized afterward.

Initial RED: the new unit suite could not import the missing UseCase. Subsequent failures exposed a test oracle's missing `ms` binding, the new implementation incorrectly reading extra renote expiry (fixed), an invalid native-token test string (fixed), the composed guest-quota fixture (fixed), and a quota expected one call too early (fixed against actual Redis). A default Node26 run could not load the existing Node24 RE2 binary; rerun used the repository-supported Node24.20.0 with isolated dependencies. No implementation success is inferred from those failed runs.

Reproduce with an independent Compose project and ports:

```sh
BACKEND_NEXT_TEST_DB_PORT=55462 BACKEND_NEXT_TEST_REDIS_PORT=56409 docker compose -p user-mute-417 -f packages/backend-next/compose.test.yml up -d --wait postgres redis
pnpm --filter backend-upstream sync:check
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/user-mute.test.ts test/unit/user-mute-cache.test.ts test/unit/stream test/unit/composition/http-app.test.ts
BACKEND_NEXT_TEST_DB_PORT=55462 BACKEND_NEXT_TEST_REDIS_PORT=56409 pnpm --filter backend-next test:integration test/integration/user-mute.test.ts test/integration/note-notifications.test.ts test/integration/streaming-lifecycle.test.ts
node scripts/backend-contract-inventory.mjs --check
node scripts/check-shipping.mjs --base eb98018616
```

This is a finite source-method comparison with explicit doubles plus new-runtime actual dependencies, not a full upstream Nest/Fastify server comparison. No schema/migration, locale, old backend API or client generation changes.

## Remaining owners

- #300: follow/block/channel/list event and cache contracts, cross-writer proof, normal consumers beyond this mute slice. #715's channel mute implementation is retained; this PR does not close #300.
- #418: packed mute/renote-mute lists.
- #420: follow notify/withReplies updates, still waiting for its following-cache prerequisite.
- #513/#199: actual expired-mute scheduler/worker, retry/process comparison. The narrow erase contract is available, but no no-op scheduler is registered.
- #301/#302/#308/#310/#311: other relation mutations, activities and jobs; parents #182/#217/#114 remain incomplete.

## CodeRabbit review disposition

CodeRabbit CLI0.9.8 reviewed21 tracked implementation/test/plan files and returned two findings. The concurrent refresh overwrite was reproduced against the literal source cache and new cache; it is preserved as [UF-036](../../../backend-next/upstream-findings/packages/backend/src/core/UserMutingService.md#uf-036-a-previous-refresh-can-overwrite-the-result-of-unmute). The replica-freshness proposal was checked against fixed CacheService/repository wiring and an actual TypeORM1.1.1 runner probe; source ordinary read routing is preserved as [UF-037](../../../backend-next/upstream-findings/packages/backend/src/core/UserMutingService.md#uf-037-replica-lag-can-populate-the-userrenote-mute-cache). The [runner observation](replica-review-observation.json) distinguishes measured selection from inferred stale-cache effects; it does not claim a live paused standby comparison. These proposals would add source-different freshness guarantees, so they are recorded rather than silently applied. Review output completed; remote result persistence reported EROFS.

## Hosted CI: existing WebSocket fixtures

The first hosted run at `34c28a6803866071b94fbaa0b26a942ca53b9390` passed the new nine integration cases and the other checks, but integration finished with two failures,3892 passed and two skipped. The old `posting-websocket`/`timeline-websocket` tests changed mute rows with direct SQL after normal sockets had already warmed the newly connected source-compatible cache. That setup bypassed the writer refresh; existing10-second facts could therefore keep the cached empty set. Both failures reproduced locally (two failed/nine passed across those two files).

The tests now create/delete normal and renote mutes through the actual listening HTTP API and wait for detached refresh completion. Block setup/removal and the existing assertions/delays remain. The current tests explicitly prove that a public mutation reaches an existing socket's10-second facts and all three timeline subscriptions. The two repaired files plus the nine new cases passed20/20 locally. This changes the test setup rather than adding a source-different global cache invalidation. An independent follow-up review checked the two-file change.
