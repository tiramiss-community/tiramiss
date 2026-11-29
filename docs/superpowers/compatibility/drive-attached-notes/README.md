# Drive attached notes (#508)

Fixed upstream: `8e07cf085adf7009583d234a208e30436f020e26`; implementation base: `a3f512dfe9`. This implements the attached-note read slice of #188. #188/#114 and attached-chat-messages #190 remain open.

The ordinary HTTP composition now serves `drive/files/attached-notes`. Its common gate requires a credential and `read:drive` before input validation. The query accepts the owner's file; current moderators may inspect another owner's or an ownerless file. Missing and foreign files share the pinned `NO_SUCH_FILE` UUID. It selects notes containing the file ID, applies exclusive ID/date pagination with ID precedence and a default10/max100 limit, then packs the entire selected page for the actual viewer. There is no timeline visibility/mute/block SQL filter: inaccessible notes remain as hidden shells, and their position counts toward the page limit. The existing shared renderer supplies independent nested visibility, following/mention/reply exceptions, viewer votes/reactions, public attachment properties/URLs and UserLite data. Normal composition uses the configured reaction Redis and actor emoji cache.

The per-root64-depth/256-Note protection used by `notes/show` remains. A page whose combined references exceed that budget is divided into smaller packing batches; a single oversized root still fails the entire request. A real HTTP/PG case returns all100 roots with200 distinct references. No schema, migration, notification, storage operation or record write is added. Table-unavailable tests verify database failures remain500 rather than partial/empty success; persisted file/note/poll/following state is checked independently.

`source-probe.mjs` reads exact pinned Git blobs and records their SHA-256/Git blob identities. It runs the literal endpoint schema/handler, QueryService pagination, NoteEntityService `packMany`/`pack` and visibility methods on actual TypeORM/PostgreSQL selection. All35 uniquely identified corpus cases bind to the real listening HTTP/PG consumer. The corpus covers ownership/moderator/ownerless/missing/empty selection, hidden and permitted private notes, self/following/mention/reply exceptions, author hidden/followers settings, nested references, duplicate/missing attachments, viewer poll/reaction data, ID/date bounds, zero/negative timestamps, parameter defaults/errors and limit bounds.

Source dependency doubles are explicit: UserLite supplies identity and author visibility settings; DriveFile supplies identity; Role/following/poll dependencies use corpus facts; emoji and reaction-buffer dependencies are empty/identity for these inputs. HTTP comparison normalizes only author/file projection to those IDs, including nested notes. Separate HTTP assertions check full attachment URL/property rotation, UserLite structure and a remote author's cached emoji URL. The dedicated reaction-Redis boundary case verifies buffered per-viewer reaction output. Existing Drive-file and notes/show regressions retain the wider shared-pack comparisons. This is not a full upstream HTTP server/common-gate comparison or a claim about every packer branch. The probe explicitly sets TypeORM's undefined-WHERE handling to `ignore`, matching the pinned handler's TypeORM0.3 moderator selection. AIDX cursor generation has a fixed node/counter; positive date-bound inputs avoid note timestamp ties.

## Reproduce

Node26.13.1 / pnpm12.9.1; dedicated Compose project `backend-next-508`, PostgreSQL55518, Redis56518 and pubsub Redis56519. Test databases and Redis prefixes are isolated per test file. User infrastructure is not used.

```sh
BACKEND_NEXT_TEST_DB_PORT=55518 BACKEND_NEXT_TEST_REDIS_PORT=56518 BACKEND_NEXT_TEST_PUBSUB_REDIS_PORT=56519 docker compose -p backend-next-508 -f packages/backend-next/compose.test.yml up -d --wait postgres redis redis-pubsub
BACKEND_NEXT_TEST_DB_PORT=55518 node docs/superpowers/compatibility/drive-attached-notes/source-probe.mjs --check
pnpm --filter backend-next test test/unit/drive/attached-notes.test.ts test/unit/composition/http-app.test.ts test/unit/note/show-note.test.ts test/unit/shared/pagination.test.ts
BACKEND_NEXT_TEST_DB_PORT=55518 BACKEND_NEXT_TEST_REDIS_PORT=56518 pnpm --filter backend-next test:integration test/integration/drive-attached-notes.test.ts test/integration/drive-attached-notes-source-http.test.ts test/integration/drive-files.test.ts test/integration/note-show.test.ts
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
pnpm --filter backend-upstream sync:check
node --test --test-concurrency=2 scripts/drive-attached-notes-contract.test.mjs scripts/drive-list-usage-contract.test.mjs scripts/drive-files-contract.test.mjs scripts/meta-cache-contract.test.mjs
node scripts/backend-contract-inventory.mjs --check
node scripts/check-shipping.mjs --base a3f512dfe9
```

The initial test-first listening HTTP check returned404. Setup failures for missing Note.visibility and Poll.noteVisibility were corrected before successful comparisons. A composition test caught the newly added route's expected ordering; that assertion was corrected. Existing pg concurrent-query deprecation output is retained as a dependency warning. Exact measured source/test input hashes and successful run summaries are in `run-results.json`. A two-file predecessor records only composition/route-assertion changes through the existing sealed parallel-input mechanism; previous evidence and unknown-drift rejection remain intact. CI discovers the tests and runs checked-in source observations without needing a pinned upstream checkout.

Legacy backend API metadata, Entity and migration files are unchanged, so legacy misskey-js generation and migration-schema checks do not apply. No CHANGELOG file was edited.

CHANGELOG candidate: backend-nextで所有ファイルの添付ノートを可視性・閲覧者情報・ページ境界を反映して照会できるように。
