# Drive chart historical read implementation plan

**Goal:** Expose existing drive/per-user-drive chart rows through normal GET/POST APIs for #477.

**Architecture:** Extend the existing chart reader and shared HTTP adapter with the two pinned series. Register their exact inherited EntitySchemas without adding migrations. Per-user totalCount/totalSize carry through gaps; global deltas and per-period counters become zero. Existing query fallback behavior remains pinned to upstream.

**Scope:** Fixed upstream `8e07cf085adf7009583d234a208e30436f020e26`; base `f479b45158`. File operations, producers, resync and chart jobs remain pending. #477/#200/#114 stay open.

- [x] Extract literal pinned schemas and Chart.getChart observations for hour/day, gaps, empty histories, group isolation, old/future/unaligned offsets and totalCount/totalSize.
- [x] Add failing unit/API tests, run red, then extend existing series metadata, schemas and HTTP routes.
- [x] Add real PG + normal listening HTTP test with inherited migration history; compare returned arrays against source observations and assert historical rows remain unchanged.
- [ ] Run near chart units, real integration, build/typecheck, fixed probe and shipping. Preserve historic evidence through exact predecessor projection if needed; run root contract checks.
- [ ] Request independent parent review; commit/push and open a develop PR using the template, with #477 partial status explicit. Monitor CI and Web review without merging.

実装 `4566812367a1fadf155a24013d43cf75926f59b4` を独立レビュー済み、PR #696を公開。root contract全件とCI/Webレビューを監視中。
