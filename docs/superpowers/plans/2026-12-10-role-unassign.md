# Role unassign implementation plan

> **For agentic workers:** Use superpowers:executing-plans for the approved unassign slice.

**Goal:** Connect `admin/roles/unassign` and its `unassignRole` audit for #313 / #547.

**Architecture:** The Role UseCase owns current primary authorization, role/member checks and transaction boundary. TypeORM deletes the assignment, updates last-use and appends the audit on the same transaction. Existing Role material invalidation and internal Redis events refresh later operations.

**Spec:** #313 / #547, fixed upstream `8e07cf085adf7009583d234a208e30436f020e26`, existing Role policy update design. The parent approved this limited prerequisite slice; assign and roleAssigned notification remain separate.

- [x] Add real HTTP/PG/Redis tests for success, access, target errors, expiry, storage/audit failure, concurrency and notification failure. Observe the absent route fail with 404.
- [x] Add Role UseCase, primary transaction adapter, composition and ordinary HTTP registration; preserve expired-row cleanup with the source's HTTP 500.
- [x] Execute pinned source methods to compare row effects, last-use, actor/info and event payload, including expiry equality. Verify the generic source API catch for plain errors.
- [x] Verify same-operation evaluation invalidation, next-request authorization, build/typecheck, related tests and shipping.
- [x] Update finite evidence and contract rows; independent review accepted the corrected implementation.
- [ ] Open a PR referencing the partial Issues and monitor its checks.

The source has nontransactional last-use/event/audit calls. The existing Role design intentionally commits required storage and audit together, waits for last-use, then treats notification failure as post-commit success. Do not silently call this a complete upstream server comparison. Unassign has no roleAssigned notification; #298 does not block this slice. #313 / #547 remain open for assign.
