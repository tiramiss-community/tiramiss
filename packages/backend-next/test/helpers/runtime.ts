/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { settleAll } from '../../src/application/settle-all.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { ResourceScope } from '../../src/platform/resource-scope.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from './database.js';
import type { Server } from 'node:http';
import type { Hono } from 'hono';
import type { Logger } from '../../src/application/logger.js';
import type { RuntimeResources } from '../../src/composition/create-runtime.js';
import type { RuntimeConfig } from '../../src/config/types.js';

export type { RuntimeResources };

export interface TestRuntime {
	config: RuntimeConfig;
	resources: RuntimeResources;
	/** Closes the HTTP apps started on this runtime first. Later calls return the first result. */
	close(): Promise<void>;
}

export interface TestHttpApp {
	app: ReturnType<typeof createBackendHttpApp>;
	server: Server;
	port: number;
	url: string;
	/** Use this instead of closeHttp(server): the runtime closes the app again, which only this allows. */
	close(): Promise<void>;
}

const owned = new WeakMap<TestRuntime, { scope: ResourceScope; apps: Hono[] }>();

/** Creates and migrates a database without connecting. Pass its config to connectTestRuntime in each test. */
export async function createMigratedTestDatabase() {
	const database = await createTestDatabase();
	try {
		await migrateDatabase(database.config.database);
	} catch (error) {
		return failAfterCleanup(error, database.close);
	}
	return database;
}

/** Creates and migrates a database, then connects to it. Closing the runtime also drops the database. */
export async function startTestRuntime(options: {
	logger?: Logger;
	/** Runs after migration. Change the config in place, or insert the rows that startup reads. */
	beforeConnect?: (config: RuntimeConfig) => void | Promise<void>;
} = {}): Promise<TestRuntime> {
	const database = await createMigratedTestDatabase();
	const scope = new ResourceScope();
	scope.defer(database.close);

	try {
		await options.beforeConnect?.(database.config);
		return await connect(database.config, scope, options.logger);
	} catch (error) {
		return failAfterCleanup(error, () => scope.close());
	}
}

/** Adds a connection to a database that already exists. Closing the runtime leaves the database. */
export async function connectTestRuntime(config: RuntimeConfig, options: { logger?: Logger } = {}): Promise<TestRuntime> {
	return connect(config, new ResourceScope(), options.logger);
}

/** Listens on `config.http`. The options replace what the app receives, not what the runtime holds. */
export async function startTestHttpApp(runtime: TestRuntime, options: {
	config?: RuntimeConfig;
	resources?: RuntimeResources;
	queueApi?: Hono;
} = {}): Promise<TestHttpApp> {
	const { scope, apps } = findOwned(runtime);
	const config = options.config ?? runtime.config;
	let closing: Promise<void> | undefined;
	const close = () => closing ??= (async () => {
		// A failed start has already cleaned up and reported to its caller.
		const started = await starting.catch(() => undefined);
		if (started) {
			await closeHttp(started.server);
		}
	})();

	// Registered first: a closed runtime refuses here, and one closed during the start waits for it.
	scope.defer(close);
	const starting = (async () => {
		const app = createBackendHttpApp(options.resources ?? runtime.resources, config, options.queueApi);
		try {
			return { app, server: await listenHttp(app, config.http) };
		} catch (error) {
			return failAfterCleanup(error, () => drainHttpAppWork(app));
		}
	})();

	const { app, server } = await starting;
	if (closing) {
		await closing;
		throw new Error('The runtime closed while the app was starting');
	}
	apps.push(app);

	const { port } = server.address() as { port: number };
	return { app, server, port, url: `http://127.0.0.1:${port}`, close };
}

/**
 * Waits for the work that every app from startTestHttpApp(runtime) started without awaiting.
 * An app built in another way is unknown to the runtime: call drainHttpAppWork(app) for it.
 */
export async function waitForBackgroundWork(runtime: TestRuntime): Promise<void> {
	await settleAll(findOwned(runtime).apps.map(app => drainHttpAppWork(app)));
}

async function failAfterCleanup(error: unknown, cleanup: () => Promise<void>): Promise<never> {
	try {
		await cleanup();
	} catch (cleanupError) {
		throw new AggregateError([error, cleanupError], 'Test startup and cleanup failed');
	}
	throw error;
}

function findOwned(runtime: TestRuntime) {
	const found = owned.get(runtime);
	if (!found) {
		throw new Error('Pass the runtime itself, not a copy: a copy does not know its apps');
	}
	return found;
}

async function connect(config: RuntimeConfig, scope: ResourceScope, logger: Logger = createLogger('test', () => {})): Promise<TestRuntime> {
	const resources = await connectResources(config, logger);
	scope.defer(() => resources.close());

	const runtime = { config, resources, close: () => scope.close() };
	owned.set(runtime, { scope, apps: [] });
	return runtime;
}
