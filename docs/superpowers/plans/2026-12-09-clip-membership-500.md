# Clip membership and favorites #500

Scope is fixed by #500/#187 and upstream `8e07cf085adf7009583d234a208e30436f020e26`. Keep #461 management and its shared update timer; #501 lists and #462 streams retain ownership of their endpoints.

1. Extract pinned ClipService.addNote/removeNote and four literal endpoint callbacks into a reproducible source corpus. Compare ownership, missing rows, duplicate/limit precedence, public favorite and private unfavorite, normal persistence failures, and non-awaited effects.
2. Add `modules/clip/membership.ts` for authorization and operation orchestration, `platform/database/clip-membership.ts` for TypeORM persistence, and connect them within existing clip HTTP composition, sharing the timer and shutdown tracking. Preserve source separate writes, without additional transactions or locks.
3. Add source-backed unit cases and dedicated listening HTTP/PostgreSQL/Redis integration tests covering actual constraints, scope/account gates, role limit, save/failure state, publication and shutdown. Run upstream sync check, build/typecheck, focused unit/integration/source checks and shipping.
4. Record finite evidence and update only #500 mapping rows. Obtain independent review, address findings, then push/open PR with #500 closure; monitor CI and hosted review without merging.
