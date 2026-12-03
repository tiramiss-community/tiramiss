/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createServer, connect, type Socket } from 'node:net';
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createTestDatabase } from '../helpers/database.js';
import { configuration, freePort, launch } from '../helpers/process.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
});
afterAll(async () => {
	await database?.close();
});

test.each(['http', 'supervisor'])('ordinary %s boot serves healthz and terminates on SIGTERM', async role => {
	const port = await freePort();
	const config = await configuration({ ...database.config, http: { port } });
	const child = launch(`built/entrypoints/${role}.js`, config.path);
	try {
		await child.ready;
		for (const path of ['/healthz', '/healthz/']) {
			const response = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { Connection: 'close' } });
			expect(response.status).toBe(200);
			expect(response.headers.get('cache-control')).toBe('no-store');
			expect(await response.text()).toBe('');
		}
		child.child.kill('SIGTERM');
		expect((await child.exit).code, child.output()).toBe(0);
		await expect(fetch(`http://127.0.0.1:${port}/healthz/`)).rejects.toThrow();
	} finally {
		await child.close();
		await config.close();
	}
});

test('subscriber loss yields 503 and SIGTERM closes its pending reconnect normally', async () => {
	const name = `health-process-${randomUUID()}`;
	const control = new Redis({ ...database.config.redis, port: Number(process.env.BACKEND_NEXT_TEST_PUBSUB_REDIS_PORT ?? 56380) });
	await control.acl('SETUSER', name, 'on', '>health-test-only', '~*', '&*', '+@all');
	const port = await freePort();
	const config = await configuration({ ...database.config, http: { port }, redisForPubsub: { ...database.config.redis, port: control.options.port, username: name, password: 'health-test-only', connectionName: name } });
	const child = launch('built/entrypoints/http.js', config.path);
	try {
		await child.ready;
		expect((await fetch(`http://127.0.0.1:${port}/healthz/`)).status).toBe(200);
		await control.acl('SETUSER', name, 'off');
		const line = String(await control.client('LIST')).split('\n').find(value => value.includes(`name=${name} `) && value.includes('flags=P '));
		expect(line).toBeDefined();
		await control.client('KILL', 'ID', line!.match(/^id=(\d+)/)![1]);
		await expect.poll(async () => (await fetch(`http://127.0.0.1:${port}/healthz/`)).status).toBe(503);
		child.child.kill('SIGTERM');
		expect((await child.exit).code, child.output()).toBe(0);
	} finally {
		await child.close();
		await config.close();
		await control.acl('DELUSER', name);
		control.disconnect();
	}
});

test.each([false, true])('blackholed Redis preserves upstream pending semantics and bounded shutdown (other probe rejects=%s)', async rejected => {
	const name = `health-blackhole-${randomUUID()}`;
	const control = new Redis({ ...database.config.redis, port: Number(process.env.BACKEND_NEXT_TEST_PUBSUB_REDIS_PORT ?? 56380) });
	await control.acl('SETUSER', name, 'on', '>health-test-only', '~*', '&*', '+@all');
	let blocked = false;
	let ping!: () => void;
	const observed = new Promise<void>(resolve => {
		ping = resolve;
	});
	const sockets = new Set<Socket>();
	const proxy = createServer(client => {
		const upstream = connect(database.config.redis.port ?? 6379, database.config.redis.host ?? '127.0.0.1');
		for (const socket of [client, upstream]) {
			sockets.add(socket);
			socket.on('error', () => {});
			socket.on('close', () => sockets.delete(socket));
		}
		client.on('data', bytes => upstream.write(bytes));
		upstream.on('data', bytes => {
			if (blocked) {
				ping();
			} else {
				client.write(bytes);
			}
		});
		client.on('close', () => upstream.destroy());
		upstream.on('close', () => client.destroy());
	});
	await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
	const port = await freePort();
	const config = await configuration({
		...database.config, http: { port },
		redis: { ...database.config.redis, port: (proxy.address() as { port: number }).port },
		redisForPubsub: { ...database.config.redis, port: control.options.port, username: name, password: 'health-test-only', connectionName: name },
		processes: { ...database.config.processes, shutdownTimeoutMs: 1000 },
	});
	const child = launch(`built/entrypoints/${rejected ? 'http' : 'supervisor'}.js`, config.path);
	try {
		await child.ready;
		expect((await fetch(`http://127.0.0.1:${port}/healthz/`)).status).toBe(200);
		blocked = true;
		if (rejected) {
			await control.acl('SETUSER', name, 'off');
			const line = String(await control.client('LIST')).split('\n').find(value => value.includes(`name=${name} `) && value.includes('flags=P '));
			expect(line).toBeDefined();
			await control.client('KILL', 'ID', line!.match(/^id=(\d+)/)![1]);
			for (let attempt = 0; attempt < 3; attempt++) {
				const response = await fetch(`http://127.0.0.1:${port}/healthz/`, { headers: { Connection: 'close' } });
				expect(response.status).toBe(503);
				expect(response.headers.get('cache-control')).toBe('no-store');
				expect(await response.text()).toBe('');
			}
		}
		let responded = false;
		const request = rejected ? Promise.resolve() : fetch(`http://127.0.0.1:${port}/healthz/`).then(() => {
			responded = true;
		}, () => {});
		await observed;
		await new Promise(resolve => setTimeout(resolve, 30));
		expect(responded).toBe(false);
		child.child.kill('SIGTERM');
		expect((await child.exit).code, child.output()).toBe(rejected ? 0 : 1);
		await request;
	} finally {
		await child.close();
		for (const socket of sockets) {
			socket.destroy();
		}
		await new Promise<void>((resolve, reject) => proxy.close(error => error ? reject(error) : resolve()));
		await config.close();
		await control.acl('DELUSER', name);
		control.disconnect();
	}
});
