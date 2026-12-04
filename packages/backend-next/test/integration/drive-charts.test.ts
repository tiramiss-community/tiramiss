/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { serve } from '@hono/node-server';
import { MiUser } from 'backend-upstream/entities';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { noteChartSchemas } from '../../src/platform/database/chart/schema.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { assertSchemaMatches } from '../../src/platform/database/check-schema.js';
import { createLogger } from '../../src/platform/logger.js';
import { createTestDatabase } from '../helpers/database.js';
import observations from '../../../../docs/superpowers/compatibility/drive-charts/source-observations.json' with { type: 'json' };

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: ReturnType<typeof serve>;
let url: string;

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	vi.spyOn(Date, 'now').mockReturnValue(observations.reads[0].now);
	resources = await connectResources(database.config, createLogger('drive-charts-test', () => {}));
	await resources.dataSource.getRepository(MiUser).insert({ id: 'reader', username: 'reader', usernameLower: 'reader', token: 'drivechartusr001' });
	app = createBackendHttpApp(resources, database.config);
	await new Promise<void>((resolve, reject) => {
		server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, address => {
			url = `http://127.0.0.1:${address.port}`;
			resolve();
		});
		server.once('error', reject);
	});
});

afterAll(async () => {
	vi.restoreAllMocks();
	try {
		if (server) {
			if ('closeAllConnections' in server) {
				server.closeAllConnections();
			}
			await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
		}
	} finally {
		try {
			if (app) {
				await drainHttpAppWork(app);
			}
		} finally {
			try {
				await resources?.close();
			} finally {
				await database?.close();
			}
		}
	}
});

test('Drive chart EntitySchemas match inherited migration definitions without DDL', async () => {
	await assertSchemaMatches(database.config.database);
});

test('normal listening HTTP reads all pinned histories, gaps and groups without changing stored rows or migration history', async () => {
	const history = await resources.dataSource.query('SELECT * FROM public.migrations ORDER BY id');
	for (const item of observations.reads) {
		const series = item.series as 'drive' | 'perUserDrive';
		const span = item.span as 'hour' | 'day';
		const repository = resources.dataSource.getRepository(noteChartSchemas[series][span]);
		await repository.clear();
		if (item.rows.length > 0) {
			await repository.insert(item.rows.map(row => ({
				date: row.date, ...(row.group === null ? {} : { group: row.group }),
				...Object.fromEntries(Object.entries(row.values).map(([key, value]) => ['___' + key.replaceAll('.', '_'), value])),
			})));
		}
		const before = await repository.find({ order: { id: 'ASC' } });
		const route = series === 'drive' ? 'drive' : 'user/drive';
		const query = new URLSearchParams({ span, limit: String(item.limit), userId: 'alice' });
		if (item.offset !== null) {
			query.set('offset', String(item.offset));
		}
		const response = await fetch(`${url}/api/charts/${route}?${query}`, { signal: AbortSignal.timeout(10000) });
		expect(response.status, JSON.stringify({ series, span, offset: item.offset, scenario: item.scenario })).toBe('expectedError' in item ? 500 : 200);
		if ('expectedError' in item) {
			expect(await response.json()).toMatchObject({ error: { code: 'INTERNAL_ERROR' } });
		} else {
			expect(await response.json()).toEqual(item.expected);
			expect(response.headers.get('Cache-Control')).toBe('public, max-age=3600');
		}
		expect(await repository.find({ order: { id: 'ASC' } })).toEqual(before);
	}
	expect(await resources.dataSource.query('SELECT * FROM public.migrations ORDER BY id')).toEqual(history);
});

test('GET and POST preserve parameter validation, unknown-user empty history, optional authentication and caching', async () => {
	const get = (path: string) => fetch(`${url}/api/charts/${path}`, { signal: AbortSignal.timeout(10000) });
	const post = (path: string, body: unknown) => fetch(`${url}/api/charts/${path}`, {
		method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
	});
	for (const path of ['drive', 'user/drive']) {
		const extra = path === 'drive' ? {} : { userId: 'missing' };
		const response = await post(path, { span: 'day', limit: 1, ...extra });
		expect(response.status).toBe(200);
		expect(response.headers.get('Cache-Control')).toBe('private, max-age=0, must-revalidate');
		const body = await response.json();
		if (path === 'user/drive') {
			expect(body).toEqual({ totalCount: [0], totalSize: [0], incCount: [0], incSize: [0], decCount: [0], decSize: [0] });
		}
		expect((await post(path, { span: 'hour', limit: '1', ...extra })).status).toBe(400);
		const signedIn = await get(`${path}?span=hour&userId=alice&i=drivechartusr001`);
		expect(signedIn.status).toBe(200);
		expect(signedIn.headers.get('Cache-Control')).toBe('private, max-age=0, must-revalidate');
		await signedIn.arrayBuffer();
		const invalidToken = await get(`${path}?span=hour&userId=alice&i=bad`);
		expect(invalidToken.status).toBe(401);
		expect(await invalidToken.json()).toMatchObject({ error: { code: 'AUTHENTICATION_FAILED' } });
	}
	for (const query of ['span=minute', 'span=hour&limit=0', 'span=hour&limit=501', 'span=hour&offset=1.5']) {
		expect((await get('drive?' + query)).status).toBe(400);
	}
	expect((await get('user/drive?span=day')).status).toBe(400);
	const limit = await get('user/drive?span=hour&limit=500&userId=missing');
	expect(limit.status).toBe(200);
	expect((await limit.json()).totalCount).toHaveLength(500);
	const invalidNumber = await get('drive?span=hour&limit=01');
	expect(invalidNumber.status).toBe(400);
	expect(await invalidNumber.json()).toMatchObject({ error: { info: { param: 'limit', reason: 'cannot cast to integer' } } });
});
