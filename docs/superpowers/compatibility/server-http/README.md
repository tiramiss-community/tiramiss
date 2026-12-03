# HTTP common header and redirect slice (#563)

This is a bounded delivery for [#563](https://github.com/tiramiss-community/tiramiss/issues/563), under #196 / #114, based on fork `599afd50bf`. The fixed upstream is `8e07cf085adf7009583d234a208e30436f020e26`. **#563 remains open.**

`src/http/server-headers.ts` owns the HSTS and external ActivityPub redirect policy. The ordinary HTTP composition installs it before every route, including not-found and health responses. `disableHsts` uses the existing upstream YAML name; absent/false enables the six-month header for configured HTTPS URLs. It does not infer HTTPS from forwarded headers.

The global filter covers 300–399 responses with a Location header and the source's AP-looking Accept expression. It preserves the source's literal HTTPS host-prefix comparison, test-mode HTTP substitution, and rejection of relative locations. Rejection returns the source's 406 text, canonical Link and removal of Location. Unrelated responses retain their status/body/headers and avoid Meta reads. HSTS and response transformation remain in HTTP adapters.

Actor alias and Note standalone adapters call the same response helper inside their existing error handlers. A private WeakMap records the evaluated status and Location for each Hono Context, allowing the outer common hook to reuse that decision even when Hono clones the Response. A changed target or status requires a new decision. It does not cache permission across requests. The ordinary `/users/:id` route and image redirects now pass through the common policy too. HSTS is set on the finalized response, including raw static/proxy Responses and error-handler responses. Discarded redirect streams are detached and cancellation is triggered without waiting for arbitrary remote cleanup; cancellation failure does not replace the policy outcome. Lookup failure clears redirect and representation headers before the original error reaches onError.

`corpus.json` contains 25 finite inputs. `source-probe.mjs` extracts the two actual conditional hook registrations from pinned `ServerService.launch`, records its source hash and input hash, and runs them in real listening Fastify with an explicit config/Meta snapshot and a synthetic route. `observations.json` is that measurement. This is not a full upstream application/DB comparison. The new Hono test consumes every observation through the existing `listenHttp` on an ephemeral TCP port, comparing status, body and selected headers. Tests separately exercise the normal composition and standalone adapter permission reuse.

Reproduce from the repository root, using Node 24.17.0 and the installed workspace dependencies:

```sh
node docs/superpowers/compatibility/server-http/source-probe.mjs --check
pnpm --filter backend-next test test/unit/composition/http-app.test.ts test/unit/config.test.ts test/unit/http/server-headers.test.ts test/unit/http/api-ip-log.test.ts test/unit/http-drain.test.ts test/unit/http-listen.test.ts test/unit/federation/actor-api.test.ts test/unit/federation/actor-alias-key.test.ts test/unit/federation/local-featured.test.ts
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
node scripts/check-shipping.mjs --base 599afd50bf
```

The measured development environment used Node 24.17.0, borrowed existing dependency links, an isolated local upstream build, direct `vitest.mjs` / TypeScript 6 `tsc6` commands equivalent to the package scripts, and pnpm 12.9.1 for shipping. The default pnpm launcher failed before execution on a read-only engine-store lock; a preinstalled pnpm binary was used for shipping. No DB/Redis or external service was changed. See `verification.json` for outcomes.

## Remaining completion work

- #400's SPA/client fallback is absent. Normal versus embed/info-card X-Frame-Options and the real API/AP/well-known/client priority comparison must follow that implementation. A synthetic fallback would not prove them.
- Existing `api-ip-log` trusted proxy resolution is exercised unchanged. This does not claim every future HTTP consumer uses the same peer resolution.
- Existing TCP/Unix listen, Unix permissions, EADDRINUSE and missing-parent errors are exercised unchanged. The full upstream startup diagnostic/exit comparison and Supervisor/listen-failure observation are still unverified.
- Source measurements use a stable explicit Meta setting. The new code retains the existing standalone adapters' current cached-Meta lookup at relevant redirects; launch-time hook installation versus settings refresh is not proven equivalent.
- No whole-server route-order, full-server upstream HTTP/PG, migrations, or full product completion claim is made. The issue, parent and whole backend remain incomplete.

## Historical input preservation

`predecessor.json` and its registry descriptor reverse only this delivery's recorded changes. The two AP adapter files also pass through a narrow exact-current check before the older alias/featured readers receive their predecessors. Stale historical bytes and unknown drift are rejected; existing receipt bytes are unchanged. The four new contract checks and three selected pre-existing historical-reader checks pass. An initial broad contract run exposed the missing reader boundary before this integration; it is retained as a superseded failure, with a full post-fix root run left to the integrating parent/CI.
