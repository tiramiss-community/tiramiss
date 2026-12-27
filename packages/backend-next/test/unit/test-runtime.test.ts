/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { once } from 'node:events';
import { createServer } from 'node:http';
import { Hono } from 'hono';
import { beforeEach, expect, test, vi } from 'vitest';
import { registerHttpAppWork } from '../../src/composition/http-app-work.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createTestDatabase, testConfig } from '../helpers/database.js';
import { connectTestRuntime, createMigratedTestDatabase, startTestHttpApp, startTestRuntime, waitForBackgroundWork, type RuntimeResources } from '../helpers/runtime.js';

vi.mock(import('../../src/composition/http-app.js'), () => ({ createBackendHttpApp: vi.fn() }));
vi.mock(import('../../src/platform/connect-resources.js'), () => ({ connectResources: vi.fn() }));
vi.mock(import('../../src/platform/database/migrate.js'), () => ({ migrateDatabase: vi.fn() }));
vi.mock(import('../helpers/database.js'), async importOriginal => ({ ...await importOriginal(), createTestDatabase: vi.fn() }));

const steps: string[] = [];
const failures = new Map<string, Error>();
const logger = { info() {}, error() {} };

async function step(name: string) {
	steps.push(name);
	const failure = failures.get(name);
	if (failure) {
		throw failure;
	}
}

function fakeResources() {
	return { close: () => step('close resources') } as unknown as RuntimeResources;
}

beforeEach(() => {
	steps.length = 0;
	failures.clear();
	vi.clearAllMocks();

	vi.mocked(createTestDatabase).mockImplementation(async () => {
		await step('create database');
		return { config: testConfig(), close: () => step('drop database') };
	});
	vi.mocked(migrateDatabase).mockImplementation(() => step('migrate'));
	vi.mocked(connectResources).mockImplementation(async () => {
		await step('connect');
		return fakeResources();
	});
	vi.mocked(createBackendHttpApp).mockImplementation(() => {
		const app = new Hono();
		app.get('/slow', async context => {
			steps.push('request accepted');
			await new Promise(resolve => setTimeout(resolve, 50));
			steps.push('request handled');
			return context.text('ok');
		});
		registerHttpAppWork(app, () => step('finish work'));
		return app;
	});
});

test('a migrated database is ready without a connection and outlives those made to it', async () => {
	const database = await createMigratedTestDatabase();
	expect(migrateDatabase).toHaveBeenCalledExactlyOnceWith(database.config.database);
	expect(steps).toEqual(['create database', 'migrate']);

	for (let count = 0; count < 2; count++) {
		steps.length = 0;
		await (await connectTestRuntime(database.config)).close();
		expect(steps).toEqual(['connect', 'close resources']);
	}

	steps.length = 0;
	await database.close();
	expect(steps).toEqual(['drop database']);
});

test.each([false, true])('a failed migration drops the database (drop fails: %s)', async dropFails => {
	const failure = new Error('migrate');
	failures.set('migrate', failure);
	if (dropFails) {
		failures.set('drop database', new Error('drop'));
	}

	const error = await createMigratedTestDatabase().catch((reason: unknown) => reason);
	expect(steps).toEqual(['create database', 'migrate', 'drop database']);
	if (dropFails) {
		expect(error).toBeInstanceOf(AggregateError);
		expect((error as AggregateError).errors).toEqual([failure, failures.get('drop database')]);
	} else {
		expect(error).toBe(failure);
	}
});

test('the config changed before connecting and the logger reach the connection', async () => {
	const runtime = await startTestRuntime({
		logger,
		beforeConnect: async config => {
			await step('before connect');
			config.redisForJobQueue = { ...config.redis, db: 2 };
		},
	});

	expect(steps).toEqual(['create database', 'migrate', 'before connect', 'connect']);
	expect(connectResources).toHaveBeenCalledExactlyOnceWith(runtime.config, logger);
	expect(runtime.config.redisForJobQueue.db).toBe(2);
	expect(runtime.config.redis.db).toBe(0);
	await runtime.close();
});

test.each(['migrate', 'before connect', 'connect'])('a failure in "%s" drops the database and is reported as is', async name => {
	const failure = new Error(name);
	failures.set(name, failure);

	await expect(startTestRuntime({ beforeConnect: () => step('before connect') })).rejects.toBe(failure);
	expect(steps.slice(-2)).toEqual([name, 'drop database']);
});

test('a failed startup reports a failed cleanup together with its cause', async () => {
	const failure = new Error('connect');
	failures.set('connect', failure);
	failures.set('drop database', new Error('drop'));

	const error = await startTestRuntime().catch((reason: unknown) => reason);
	expect(error).toBeInstanceOf(AggregateError);
	expect((error as AggregateError).errors[0]).toBe(failure);
	expect((error as AggregateError).errors[1]).toMatchObject({ errors: [failures.get('drop database')] });
});

test('an additional connection leaves the database when it closes or fails to open', async () => {
	const config = testConfig();
	const runtime = await connectTestRuntime(config, { logger });
	expect(connectResources).toHaveBeenCalledExactlyOnceWith(config, logger);
	await runtime.close();

	const failure = new Error('connect');
	failures.set('connect', failure);
	await expect(connectTestRuntime(config)).rejects.toBe(failure);
	expect(steps).toEqual(['connect', 'close resources', 'connect']);
});

test('the app is built from the runtime unless a part is replaced', async () => {
	const runtime = await startTestRuntime();
	const first = await startTestHttpApp(runtime);
	expect(createBackendHttpApp).toHaveBeenLastCalledWith(runtime.resources, runtime.config, undefined);

	const config = { ...runtime.config, trustProxy: true };
	const resources = fakeResources();
	const queueApi = new Hono();
	const second = await startTestHttpApp(runtime, { config, resources, queueApi });
	expect(createBackendHttpApp).toHaveBeenLastCalledWith(resources, config, queueApi);

	expect(second.port).not.toBe(first.port);
	for (const http of [first, second]) {
		expect(await (await fetch(`${http.url}/slow`)).text()).toBe('ok');
	}
	await runtime.close();
});

test('closing finishes accepted requests and their work, then releases the connection and the database', async () => {
	const runtime = await startTestRuntime();
	const http = await startTestHttpApp(runtime);
	const response = fetch(`${http.url}/slow`);
	await vi.waitFor(() => expect(steps).toContain('request accepted'));
	steps.length = 0;

	await runtime.close();
	expect((await response).status).toBe(200);
	expect(steps).toEqual(['request handled', 'finish work', 'close resources', 'drop database']);
	expect(http.server.listening).toBe(false);
});

test('an app closed early and a runtime closed twice release everything once', async () => {
	const runtime = await startTestRuntime();
	const http = await startTestHttpApp(runtime);
	steps.length = 0;

	await http.close();
	await http.close();
	expect(steps).toEqual(['finish work']);
	await runtime.close();
	await runtime.close();
	expect(steps).toEqual(['finish work', 'close resources', 'drop database']);
});

test('every step of closing runs and every failure is reported', async () => {
	const runtime = await startTestRuntime();
	await startTestHttpApp(runtime);
	steps.length = 0;
	const names = ['finish work', 'close resources', 'drop database'];
	for (const name of names) {
		failures.set(name, new Error(name));
	}

	await expect(runtime.close()).rejects.toMatchObject({ errors: names.map(name => failures.get(name)) });
	expect(steps).toEqual(names);
});

test('a port in use finishes the work of the rejected app and leaves the runtime to its owner', async () => {
	const occupied = createServer().listen(0);
	await once(occupied, 'listening');
	try {
		const { port } = occupied.address() as { port: number };
		const runtime = await startTestRuntime({ beforeConnect: config => {
			config.http = { port };
		} });
		steps.length = 0;
		await expect(startTestHttpApp(runtime)).rejects.toMatchObject({ code: 'EADDRINUSE' });
		expect(steps).toEqual(['finish work']);

		failures.set('finish work', new Error('finish work'));
		await expect(startTestHttpApp(runtime)).rejects.toMatchObject({
			errors: [expect.objectContaining({ code: 'EADDRINUSE' }), failures.get('finish work')],
		});

		steps.length = 0;
		await runtime.close();
		expect(steps).toEqual(['close resources', 'drop database']);
	} finally {
		occupied.close();
	}
});

test('a closed runtime rejects an app before building it', async () => {
	const runtime = await startTestRuntime();
	await runtime.close();

	await expect(startTestHttpApp(runtime)).rejects.toThrow('already closing');
	expect(createBackendHttpApp).not.toHaveBeenCalled();
});

test('a runtime closed while an app starts closes that app before its connection', async () => {
	const reserved = createServer().listen(0);
	await once(reserved, 'listening');
	const { port } = reserved.address() as { port: number };
	reserved.close();
	await once(reserved, 'close');
	const runtime = await startTestRuntime({ beforeConnect: config => {
		config.http = { port };
	} });
	steps.length = 0;

	const starting = expect(startTestHttpApp(runtime)).rejects.toThrow('closed while the app was starting');
	await runtime.close();
	expect(steps).toEqual(['finish work', 'close resources', 'drop database']);
	await starting;

	const next = createServer().listen(port);
	await once(next, 'listening');
	next.close();
});

test.each([false, true])('waiting covers the work of every app on the runtime (first app fails: %s)', async fails => {
	const runtime = await startTestRuntime();
	const failure = new Error('first work');
	let release!: () => void;
	const released = new Promise<void>(resolve => {
		release = resolve;
	});
	const finished: string[] = [];
	for (const name of ['first', 'second']) {
		const { app } = await startTestHttpApp(runtime);
		registerHttpAppWork(app, async () => {
			if (name === 'second') {
				await released;
			}
			finished.push(name);
			if (fails && name === 'first') {
				throw failure;
			}
		});
	}

	let settled = false;
	const waiting = waitForBackgroundWork(runtime).then(() => undefined, (error: unknown) => error).finally(() => {
		settled = true;
	});
	await new Promise(resolve => setImmediate(resolve));
	expect(finished).toEqual(['first']);
	expect(settled).toBe(false);

	release();
	expect(await waiting).toBe(fails ? failure : undefined);
	expect(finished).toEqual(['first', 'second']);
	await runtime.close().catch(() => {});
});

test('waiting on a copy of the runtime is rejected', async () => {
	const runtime = await startTestRuntime();
	await startTestHttpApp(runtime);
	await expect(waitForBackgroundWork({ ...runtime })).rejects.toThrow('not a copy');
	await runtime.close();
});

test('a copy of the runtime is rejected before anything listens', async () => {
	const runtime = await startTestRuntime();
	await expect(startTestHttpApp({ ...runtime })).rejects.toThrow('not a copy');
	expect(createBackendHttpApp).not.toHaveBeenCalled();
	await runtime.close();
});
