/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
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

const scopes = new WeakMap<TestRuntime, ResourceScope>();

/** Creates and migrates a database, then connects to it. Closing the runtime also drops the database. */
export async function startTestRuntime(options: {
	logger?: Logger;
	/** Runs after migration. Change the config in place, or insert the rows that startup reads. */
	beforeConnect?: (config: RuntimeConfig) => void | Promise<void>;
} = {}): Promise<TestRuntime> {
	const database = await createTestDatabase();
	const scope = new ResourceScope();
	scope.defer(database.close);

	try {
		await migrateDatabase(database.config.database);
		await options.beforeConnect?.(database.config);
		return await connect(database.config, scope, options.logger);
	} catch (error) {
		try {
			await scope.close();
		} catch (cleanupError) {
			throw new AggregateError([error, cleanupError], 'Test runtime startup and cleanup failed');
		}
		throw error;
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
	const scope = scopes.get(runtime);
	if (!scope) {
		throw new Error('Pass the runtime itself, not a copy: the copy cannot close the app');
	}

	const config = options.config ?? runtime.config;
	const app = createBackendHttpApp(options.resources ?? runtime.resources, config, options.queueApi);
	const server = await listenHttp(app, config.http);
	let closing: Promise<void> | undefined;
	const close = () => closing ??= closeHttp(server);

	try {
		scope.defer(close);
	} catch (error) {
		await close();
		throw error;
	}

	const { port } = server.address() as { port: number };
	return { app, server, port, url: `http://127.0.0.1:${port}`, close };
}

async function connect(config: RuntimeConfig, scope: ResourceScope, logger: Logger = createLogger('test', () => {})): Promise<TestRuntime> {
	const resources = await connectResources(config, logger);
	scope.defer(() => resources.close());

	const runtime = { config, resources, close: () => scope.close() };
	scopes.set(runtime, scope);
	return runtime;
}
