# #579 HTTP access metadata

Base `85aef2b879`. Upstream source is pinned to `8e07cf085adf7009583d234a208e30436f020e26`.

`logging.access.statusClasses` accepts any subset of `2xx`, `3xx`, `4xx`, and `5xx` and defaults to empty. Duplicate classes collapse to one entry. `logging.access.bodies.request` and `response` default to false. The positive integer limit defaults to 16,384 bytes and accepts at most 131,072 bytes. Invalid fields produce `INVALID_CONFIG` during configuration loading.

Each completed HTTP response in a selected class produces one access line through the runtime logger's sink. The JSON schema includes the registered Hono route template or null, status, method, wall-clock timestamp, monotonic duration in milliseconds, numeric Content-Length or null, optional error type, and Node cluster process identity. A disconnect before `ServerResponse.finish` produces zero access lines. The shutdown drain continues to wait for accepted work after a disconnect. JSON and pretty share the regular logger's output and quiet settings. Pretty honors `MK_WITH_LOG_TIME`. Access status selection applies independently of normal log levels and domain thresholds. Like upstream, access JSON includes `processId`, `isPrimary`, and `workerId`. Backend-next's supervisor uses child processes, so its HTTP process normally reports `isPrimary: true` and `workerId: null` under Node cluster semantics.

Body settings are validated only. When either flag is true, the HTTP startup warning uses the active logger format and normal warning threshold. Production uses the upstream message `logging.access.bodies is disabled in production mode`. Other environments use `logging.access.bodies is unavailable in backend-next`. Access records contain neither body, and the adapter inspects no request headers or URL. The only response header value it records is the numeric Content-Length.

**#579 remains open.** Hono's public `Response` exposes a stream for both finite bodies and responses created from a live stream. The HTTP logger cannot distinguish their origins at that boundary. Body capture needs explicit bounded request parsing and response generation boundaries that identify finite content before capture and allow redaction without changing streaming behavior.

## Fixed-source observations

[source-probe.mjs](source-probe.mjs) reads the four pinned Git blobs for `LogManager`, `LogNormalizer`, `http-access-log`, and `JsonConsoleBackend`. It removes import declarations and transpiles the source into a VM with fixed clock, process identity, and environment. A Fastify hook double runs `onRequest`, `onError`, `onSend`, and `onResponse`, and the JSON backend writes into an injected sink. [observations.json](observations.json) contains the input SHA-256 digests, 18 configuration cases, and eight hook cases including a stream whose reader must stay untouched. These are source-method observations. The loopback tests exercise backend-next's real listener and use observed JSON as the comparison for the shared metadata fields.

```sh
node docs/superpowers/compatibility/http-access-log/source-probe.mjs --check
pnpm --filter backend-upstream build
pnpm --filter backend-next build
pnpm --filter backend-next typecheck
pnpm --filter backend-next test --pool=threads test/unit/http-access-log.test.ts test/unit/http-access-log-config.test.ts test/unit/http-access-log-observer.test.ts test/unit/http-drain.test.ts test/unit/http-listen.test.ts test/unit/logger.test.ts test/unit/logging-format.test.ts test/unit/log-output.test.ts test/unit/config.test.ts
node scripts/check-shipping.mjs --base 85aef2b879
```

The fixed-source check passed 18 configuration and eight hook cases. The final focused runtime run passed 145 tests across nine files on a host using repository-supported Node 24.17.0, matching the existing native dependency ABI. This includes real listening stream, disconnect, shutdown refusal, throwing-sink and HTTP framing cases. Two observer regressions reproduced sink failure propagation and third-argument header loss before their fixes; the pipelined shutdown case also failed before observation was moved ahead of the draining response. Six historical contract files passed 21 tests. Build, typecheck, changed-file lint, SPDX and locale safety passed. Sandbox socket bind failures were rechecked by the successful host run.

[predecessor.json](predecessor.json) records only the exact shared config/logger/formatter/HTTP/composition transitions from the fixed base. Existing historical receipts remain unchanged, and unknown source drift is rejected. Content-Length checks cover automatic and explicit finite responses, HEAD with zero delivered bytes, a valid chunked stream, and an explicit-length stream; the logged size is the declared representation length rather than a count of delivered bytes. The adapter does not change Node response arguments, and a failed output sink cannot stop later completion listeners.

The Web review follow-up uses a final fallback after all registered routes to mark unmatched requests. It delegates to Hono's existing `notFound()` handler, preserving default 404 bytes and headers. Registered wildcard handlers retain their route even when they deliberately return 404 via `notFound()`. A baseline listener comparison covers unknown `/api/*`, wrong-method requests, and matched wildcard 200/404 responses. [review-predecessor.json](review-predecessor.json) retains the exact first-head transitions without changing the earlier predecessor record.

The combined-branch follow-up adds [combined-predecessor.json](combined-predecessor.json), a direct exact composition binding from the common base. The access-log tests isolate this verified component before following the unmerged first-head proof; the shared projection engine is unchanged. [parallel-verification.json](parallel-verification.json) records three independently merged source subsets against fixed antenna/channel heads, exact target hashes, absent-component rejection and unknown-byte rejection. A separate clone of the combined tree passed 33 nearby historical/projection consumers; the original combined checkout was not modified.
