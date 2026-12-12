# Testing

変更の検証・テストの追加を行う人向け。

[Contribution guide](../../CONTRIBUTING.md)

You can run non-backend tests by executing following commands:
```sh
pnpm --filter frontend test
pnpm --filter misskey-js test
```

Backend tests require manual preparation of servers. See the next section for more on this.

## Backend
There are three types of test codes for the backend:
- Unit tests: [`/packages/backend/test/unit`](/packages/backend/test/unit)
- Single-server E2E tests: [`/packages/backend/test/e2e`](/packages/backend/test/e2e)
- Multiple-server E2E tests: [`/packages/backend/test-federation`](/packages/backend/test-federation)

### Things to know about the test database and config

Build the project with `pnpm build` first. The tests use `built/meta.json` and workspace builds such as `misskey-js` and `i18n`.

- The backend test scripts compile the configuration with `NODE_ENV=test` before running Vitest. The input defaults to `.config/test.yml`. An exported `MISSKEY_CONFIG_YML` overrides it even in tests.
- Verify that the selected YAML exists. A missing file can leave stale settings in `built/.config.json`. If `built/._config_.json` exists, it takes precedence. Do not run other commands that regenerate the config in this checkout while testing.
- Before running tests, check the effective DB and Redis hosts, ports and database names or indexes. Check for connection overrides in `db.extra`, including `connectionString`. Use only disposable instances. Tests can recreate the schema from entities without running migrations, and the reset endpoint can flush Redis. Never use the user's `misskey-infra` project.
- For single-server E2E, reserve both `port` and `port + 1000` for the server and its controller. The test launcher can forcibly stop an existing process listening on the server port. Stop if you cannot verify isolation.

### Running Unit Tests or Single-server E2E Tests
1. Create a config file if needed. Keep any existing local settings:
```sh
cp -n .github/misskey/test.yml .config/
```

2. Start DB and Redis servers for testing:
```sh
docker compose -f packages/backend/test/compose.yml up -d
```
Instead, you can prepare an empty (data can be erased) DB and edit `.config/test.yml` appropriately.

3. Check the settings above. With the default test YAML, unset `MISSKEY_CONFIG_YML`, run `NODE_ENV=test pnpm --filter backend compile-config` and verify the generated settings before running the tests:
```sh
pnpm --filter backend test     # unit tests
pnpm --filter backend test:e2e # single-server E2E tests
```
If you want to run a specific test, run as a following command:
```sh
pnpm --filter backend test -- packages/backend/test/unit/activitypub.ts
pnpm --filter backend test:e2e -- packages/backend/test/e2e/nodeinfo.ts
```

### Running Multiple-server E2E Tests
The federation containers mount their own configuration at `/misskey/built/._config_.json` (see `compose.a.yml` and `compose.b.yml`). They run two servers in Docker after `pnpm build`. The tester container runs `test:fed`, which invokes `compile-config` separately.
See [`/packages/backend/test-federation/README.md`](/packages/backend/test-federation/README.md).

## Frontend E2E tests
Frontend E2E tests run Playwright against a backend started with `NODE_ENV=test`.

Check the [test environment](#things-to-know-about-the-test-database-and-config) first. Verify the settings in `.github/misskey/test.yml` or the override selected by `MISSKEY_CONFIG_YML`, and check for an overriding JSON file. The runner expects `http://localhost:61812` even with a custom config.

Both `pnpm e2e` and `pnpm start:test` overwrite `.config/test.yml` with `.github/misskey/test.yml`, so local edits to it are lost.

1. Build the project:
```sh
pnpm build
```

2. Start DB and Redis servers for testing (the same ones as the backend tests) in the background:
```sh
docker compose -f packages/backend/test/compose.yml up -d
```

3. Install Chromium for Playwright:
```sh
pnpm --filter frontend exec playwright install chromium
```
CI adds `--with-deps` to also install the OS packages Chromium needs.

4. Run the tests:
```sh
pnpm e2e
```
This starts the backend on `http://localhost:61812`, waits for it, and runs `pnpm --filter frontend test:e2e`.
To keep the server running between runs, start it with `pnpm start:test` in one terminal and run `pnpm --filter frontend test:e2e` in another.

The tests reset the database and Redis through the `reset-db` endpoint.
Screenshots and traces of failed tests are saved in `packages/frontend/test/e2e/artifacts`.

## Continuous integration
Misskey uses GitHub Actions for executing automated tests.
The lint and typecheck jobs in `lint.yml` allow failures. The corresponding steps in `test-backend-next.yml` must pass.
Configuration files are located in [`/.github/workflows`](/.github/workflows).
