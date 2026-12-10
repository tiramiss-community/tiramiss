# Active muted Channel list (#504)

The ordinary `POST /api/channels/mute/list` now requires `read:channels`, rejects suspended and moved accounts in the existing source order, accepts an object without pagination, and returns nondetailed Channels. It reads the requesting user's active saved mutes directly: null expiry or expiry strictly after the query clock. Equal and past rows are excluded without deleting them or changing the mute cache. The TypeORM entity query coalesces duplicate joins; the packer sorts Channel IDs with `localeCompare`.

Fixed source: `misskey-dev/misskey` `8e07cf085adf7009583d234a208e30436f020e26`. Fork base: `ed9823a42a`. The existing upstream sync manifest is unchanged. `test/helpers/channel-mute-list-source.ts` verifies pinned full-source hashes and runs the literal endpoint callback, `ChannelMutingService.list`, and `ChannelEntityService.pack` / `packMany` against the same real PostgreSQL repositories. Only the clock, ID parser and Drive public-URL collaborator are supplied. Banner comparison uses a stored internal file with its saved public URL; this does not prove every Drive URL conversion, full upstream HTTP/Nest, replica lag, or complete Note rendering.

The fork tests use the normal listening HTTP composition, token authentication and real PostgreSQL/Redis. They cover an empty list; null/past/equal/future and changing query clocks; duplicate rows; viewer separation; Channel ID order; ignored pagination; archived/sensitive Channels; missing pinned Notes; following/favorite/mute fields; a saved banner; read/write scope, Bearer precedence and suspension/move gates. The source's batch reads execute even with no Channels and when detailed pins are omitted. Renaming `channel_muting`, `drive_file`, and `note` independently proves their read failures propagate as internal API errors and recovery leaves storage unchanged. A warm cache continues to contain an expired saved mute while the active list excludes it, and the request leaves both shared and memory cache unchanged.

The first normal HTTP test failed with 404 before the endpoint was added. The new integration suite passes 8 tests. Unit input/gate checks and existing channel-mute/composition regressions are measured separately in `verification.json`.

Use Node 24.17.0 and the repository's pnpm 12.9.1. Start dedicated dependencies, then run:

```sh
BACKEND_NEXT_TEST_DB_PORT=55504 BACKEND_NEXT_TEST_REDIS_PORT=56504 docker compose -p channel-mute-list-504 -f packages/backend-next/compose.test.yml up -d postgres redis
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-next test test/unit/channel-mute-list.test.ts test/unit/channel-mute.test.ts test/unit/composition/http-app.test.ts
BACKEND_NEXT_TEST_DB_PORT=55504 BACKEND_NEXT_TEST_REDIS_PORT=56504 pnpm --filter backend-next test:integration test/integration/channel-mute-list.test.ts test/integration/channel-mute.test.ts test/integration/channel-management.test.ts
node --test scripts/channel-mute-list-contract.test.mjs
node scripts/check-shipping.mjs --base ed9823a42a
```

The local dependency snapshot was copied from the existing #502 review checkout because pnpm's dependency-operation lock directory is read-only in this environment; local test/typecheck commands call the installed executables directly. The pinned dependency versions and lockfile remain unchanged.

This completes the finite list endpoint contract. Existing create/delete/cache/expiry-storage evidence remains in [channel-mute](../channel-mute/README.md); its historical exclusion of the packed list is superseded here. This slice does not close #504: HTTP timeline consumers and the remaining cross-domain comparison must be audited separately. The actual expiry worker/scheduler belongs to #513, Channel follow to #503, general Channel lists to #505, and timeline/featured to #506. #187/#196/#114 remain open. Ordinary replica reads and the existing public-file-URL conversion retain their current behavior; no stronger cache or ordering guarantees are added.
