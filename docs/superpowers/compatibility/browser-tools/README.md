# /bios and /cli HTTP slice (#561)

The ordinary backend-next HTTP composition now serves `GET`/`HEAD /bios` and `/cli`, including query strings and AP-looking Accept headers, as the fixed upstream's repair tool and simple browser client HTML. Both use the existing fixed `upstreamRelease.version`, `text/html; charset=utf-8` and `X-Frame-Options: DENY`; they add no cache policy, redirect, cookie or Clear-Site-Data header. Existing dedicated `/static-assets/misc/{bios,cli}.{css,js}` files supply the linked assets. HTTP headers stay in the browser-control adapter and rendering stays in the web module.

The comparison fixes upstream `8e07cf085adf7009583d234a208e30436f020e26` and fork base `6a48ed83ff`. The new `browser-tools` fixtures contain the unchanged upstream TSX views and the upstream package version. The helper also checks the existing `user-feeds` source fixture digests and extracts the actual two route registrations, client frame hook and `HtmlTemplateService.replyHtml`. It executes these with real Fastify and Kitajs rendering over listening HTTP, without Nest, DB or the rest of ClientServerService. The expected version comes from the source fixture independently of the runtime's version constant.

Eight source/new HTTP comparisons cover both pages, GET/HEAD, plain HTML requests and query strings with AP Accept. Two further ordinary HTTP tests verify global HSTS and all four linked asset bodies. These run in the existing mandatory integration lane and require no DB/Redis. The initial run failed all ten tests because both routes returned 404; after implementation all ten pass. Existing browser-control96 and composition/header68 are separate regression checks. `verification.json` binds measured inputs and outcomes; `predecessor.json` preserves exact prior inputs through the existing registry without rewriting old receipts.

Reproduce from the repository root with the pinned workspace dependencies:

```sh
pnpm --filter backend-next test:integration test/integration/browser-tools.test.ts test/integration/browser-control.test.ts
pnpm --filter backend-next test test/unit/composition/http-app.test.ts test/unit/http/server-headers.test.ts
pnpm --filter backend-next... build
pnpm --filter backend-next... typecheck
node --test scripts/browser-tools-contract.test.mjs scripts/browser-control-contract.test.mjs
node scripts/check-shipping.mjs --base 6a48ed83ff
```

This run used Node26.13.1 and existing Node26 dependency links in an isolated worktree, with a local backend-upstream build. Direct Vitest/TypeScript6 commands matched the package scripts. The default pnpm launcher encountered a read-only engine-store lock; shipping used the existing pnpm12.9.1 binary with `verifyDepsBeforeRun=false` to avoid installing dependencies. Earlier mixed Node24/26 links failed before tests and were replaced only inside this worktree. No shared dependencies were rebuilt and no DB/Redis was started or mutated.

This completes the two finite route contracts only. It does not prove browser interaction with localStorage/API, all original simple-client API capabilities, full upstream server/PG, non-GET/HEAD parser/not-found behavior, SPA/embed pages, `/url` or full fallback precedence, general client errors, or startup diagnostics. Prior browser-control receipts remain historical; their `/bios`/`/cli` exclusions are superseded by this narrow slice. #561/#563/#196/#114 remain open.

CHANGELOG candidate: `Feat: 新バックエンドから修復ツールと簡易ブラウザクライアントを開けるようにする`.

## Startup cleanup review follow-up (#705)

The comparison now puts source startup and backend composition/listen inside the same `try` and closes whichever servers started in `finally`. Backend startup failure therefore cannot leave the already-listening source behind. The original `verification.json` stays historical; `cleanup-predecessor.json` and its registry descriptor restore the exact original test input. The unchanged ten HTTP/asset comparisons and test typecheck pass after this test-only change.
