# Browser cache controls and non-WebSocket streaming (#561)

This slice connects `GET` / `POST /api/clear-browser-cache`, `GET` / `HEAD /flush`, and ordinary `GET` / `HEAD /streaming` to the normal backend-next HTTP composition.

- Unsupported verbs retain the source 404 without API CORS/cache headers; QUERY retains its required content-type/body checks. The cache API sends the pinned four Clear-Site-Data directives with an empty 204. Other methods return 405 after the API's parser checks. CORS preflight retains strict missing-header rejection. JSON/text parsing, malformed/empty JSON, reserved JSON properties, unsupported media, the one-MiB limit, and the multipart plugin's unconsumed-body behavior are compared.
- `/flush` serves the fixed FlushPage HTML and `http-flush-failed` cookie. An absent Origin permits Clear-Site-Data. A present Origin permits it only for HTTPS and the configured host, including the port. Invalid URLs enter the scoped client 500 page, with the correlation ID also passed to the ordinary resource logger.
- Non-WebSocket `/streaming` returns an empty 503 and `Cache-Control: private, max-age=0`. Both client paths use `X-Frame-Options: DENY`; existing global HSTS still applies.

The source helper compiles literal callbacks and the frame header hook from `misskey-dev/misskey` revision `8e07cf085adf7009583d234a208e30436f020e26`. It runs real listening Fastify alongside the normal Hono composition over Node HTTP. CORS and multipart are real test-only plugins. FlushPage is compiled from the pinned TSX, and the previously pinned ErrorPage renderer is checked separately. The source logger is a no-op; backend-next's logger correlation is asserted separately. The helper substitutes the trivial `replyHtml` content-type/send operation. It does not boot the full upstream application, DB, Redis, or frontend JavaScript. Fixture manifests verify source bytes without requiring Git history in CI.

The comparison covers 96 inputs: API methods/preflight and request parsers, absent/same/foreign/HTTP/invalid Origin, default and explicit ports, configured HTTP/HTTPS hosts, and GET/HEAD behavior. UUID values alone are normalized in HTML body comparisons; a separate test verifies a real UUID matches the log event. Listening comparisons are part of the existing mandatory integration job: `vitest.integration.config.ts` includes `test/integration/**/*.test.ts`, and CI runs `pnpm --filter backend-next test:integration`. The `app.request` diagnostic and composition checks remain in the unit job.

Run from the repository root:

```sh
pnpm --filter backend-next test test/unit/composition/http-app.test.ts test/unit/user-feed-errors.test.ts
pnpm --filter backend-next test:integration test/integration/browser-control.test.ts
pnpm --filter backend-next... typecheck
pnpm --filter backend-next... build
node --test scripts/browser-control-contract.test.mjs
node scripts/check-shipping.mjs --base e49ae62f7814a6a5dbe20b592d273f54c630a218
```

`verification.json` retains the original executed checks. `test-placement-verification.json` records the later unit/integration split without reclassifying those original measurements. `predecessor.json` and its registered descriptor retain exact historical inputs when this change extends shared composition, package, and inventory files; previous measurements are not reclassified as new runs.

Remaining #561 work includes `/bios`, `/cli`, general client error handling, and SPA/fallback precedence. #400 is still open, as are #561, #563, #196, and #114. This slice does not change WebSocket upgrade handling or prove full browser execution, every MIME/framing variant, all HTTP header parity, or complete API/AP/well-known/client registration priority.
