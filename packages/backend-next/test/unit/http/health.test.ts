/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Fastify from 'fastify';
import { expect, test } from 'vitest';
import { createHealthHttpApp } from '../../../src/http/health.js';

const source = readFileSync(new URL('../../fixtures/health/HealthServerService.ts.txt', import.meta.url), 'utf8');
expect(createHash('sha256').update(source).digest('hex')).toBe('6c9b7fc038ba1f07fa5be02d055b47f124d7bd01c68e81c6450f3f7c4b7fcb02');
const body = source.slice(source.indexOf("\t\tfastify.get('/'"), source.indexOf('\n\t\tdone();')).replace('new Promise<void>', 'new Promise');
const register = new Function('fastify', 'readyRef', body);
const targets = ['redis', 'redisForPub', 'redisForSub', 'redisForTimelines', 'redisForReactions', 'db', 'meilisearch'];

test.each([null, 'not-ready', ...targets])('matches pinned upstream empty HTTP response for %s', async failure => {
	const ready = failure !== 'not-ready';
	const probe = (name: string) => async () => {
		if (failure === name) {
			throw Error('private-connection-marker');
		}
	};
	const checks = Object.fromEntries(targets.map(name => [name, { ping: probe(name), query: probe(name), health: probe(name) }]));
	const upstream = Fastify();
	await upstream.register(async server => {
		register.call(checks, server, { value: ready });
	}, { prefix: '/healthz' });
	await upstream.ready();
	try {
		const reference = await upstream.inject('/healthz/');
		const app = createHealthHttpApp(async () => {
			const values = await Promise.allSettled(targets.map(name => probe(name)()));
			return values.every(value => value.status === 'fulfilled');
		}, () => ready);
		const response = await app.request('/healthz/');
		expect(response.status).toBe(failure === null ? 200 : 503);
		expect(response.status).toBe(reference.statusCode);
		expect(response.headers.get('cache-control')).toBe(reference.headers['cache-control']);
		expect(await response.text()).toBe(reference.body);
		expect(reference.body).toBe('');
	} finally {
		await upstream.close();
	}
});

test('checks readiness again when shutdown begins during an accepted probe', async () => {
	let ready = true;
	let release!: (healthy: boolean) => void;
	const pending = new Promise<boolean>(resolve => {
		release = resolve;
	});
	const response = createHealthHttpApp(() => pending, () => ready).request('/healthz/');
	ready = false;
	release(true);
	expect((await response).status).toBe(503);
});

test('suppresses unexpected dependency errors and supports HEAD with empty response', async () => {
	const app = createHealthHttpApp(async () => {
		throw Error('private-marker');
	}, () => true);
	for (const method of ['GET', 'HEAD']) {
		const response = await app.request('/healthz/', { method });
		expect(response.status).toBe(503);
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(await response.text()).toBe('');
	}
});

test.each(['/healthz', '/healthz/'])('matches Fastify prefix route %s', async path => {
	const ok = async () => {};
	const checks = Object.fromEntries(targets.map(name => [name, { ping: ok, query: ok, health: ok }]));
	const upstream = Fastify();
	await upstream.register(async server => {
		register.call(checks, server, { value: true });
	}, { prefix: '/healthz' });
	try {
		const reference = await upstream.inject(path);
		const response = await createHealthHttpApp(async () => true, () => true).request(path);
		expect(reference.statusCode).toBe(200);
		expect(response.status).toBe(reference.statusCode);
		expect(await response.text()).toBe(reference.body);
	} finally {
		await upstream.close();
	}
});

test('not-ready responds without waiting for an outstanding dependency', async () => {
	const response = await createHealthHttpApp(() => new Promise(() => {}), () => false).request('/healthz/');
	expect(response.status).toBe(503);
});

test('literal upstream also leaves a health probe pending until its Redis PING settles', async () => {
	let release!: () => void;
	const pending = new Promise<void>(resolve => {
		release = resolve;
	});
	let entered!: () => void;
	const started = new Promise<void>(resolve => {
		entered = resolve;
	});
	const ok = async () => {};
	const checks = Object.fromEntries(targets.map(name => [name, { ping: ok, query: ok, health: ok }]));
	checks.redis.ping = async () => {
		entered();
		await pending;
	};
	const upstream = Fastify();
	await upstream.register(async server => {
		register.call(checks, server, { value: true });
	}, { prefix: '/healthz' });
	let responded = false;
	const request = upstream.inject('/healthz/').then(response => {
		responded = true;
		return response;
	});
	try {
		await started;
		await Promise.resolve();
		expect(responded).toBe(false);
		release();
		expect((await request).statusCode).toBe(200);
	} finally {
		release();
		await upstream.close();
	}
});
