/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { MiFollowing, MiInstance, MiMeta } from 'backend-upstream/entities';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { createTestLogger } from '../helpers/logger.js';
import { seedRoleHttp } from '../helpers/role-http.js';
import { createInstanceSource } from '../helpers/instance-read-source.js';
import type { SourceObservation } from '../helpers/instance-read-source.js';
import type { Server } from 'node:http';

const sourceMode = process.env.BACKEND_NEXT_INSTANCE_SOURCE;
const receipt = new URL('../../../../docs/superpowers/compatibility/instance-read/observations.json', import.meta.url);
const meta = {
	federation: 'none' as const,
	blockedHosts: ['remote.test'], silencedHosts: ['remote.test'], mediaSilencedHosts: ['remote.test'],
	deliverSuspendedSoftware: [{ software: 'suspended', versionRange: '*' }],
};
const noHostRules = { ...meta, blockedHosts: [], silencedHosts: [] };
const sample = [
	{ id: 'instance1', host: 'remote.test', usersCount: 2, notesCount: 1, followingCount: 4, followersCount: 1,
		softwareName: 'suspended', name: 'Remote', openRegistrations: false, isNotResponding: true, latestRequestReceivedAt: new Date('2024-01-02') },
	{ id: 'instance2', host: 'sub.remote.test', usersCount: 3, notesCount: 4, followingCount: 0, followersCount: 2, latestRequestReceivedAt: new Date('2024-01-04') },
	{ id: 'instance3', host: 'xn--r8jz45g.test', usersCount: 4, notesCount: 2, followingCount: 1, followersCount: 0,
		suspensionState: 'manuallySuspended' as const, softwareName: 'suspended', latestRequestReceivedAt: new Date('2024-01-03') },
	{ id: 'instance4', host: 'under_score.test', usersCount: 1, notesCount: 3, followingCount: 0, followersCount: 0,
		suspensionState: 'goneSuspended' as const, latestRequestReceivedAt: new Date('2024-01-01') },
	{ id: 'instance5', host: 'underXscore.test', usersCount: 0, notesCount: 0, followingCount: 2, followersCount: 3,
		suspensionState: 'autoSuspendedForNotResponding' as const, isNotResponding: true },
];
const sortFields = new Map([
	['pubSub', 'followersCount'], ['notes', 'notesCount'], ['users', 'usersCount'],
	['following', 'followingCount'], ['followers', 'followersCount'],
	['firstRetrievedAt', 'firstRetrievedAt'], ['latestRequestReceivedAt', 'latestRequestReceivedAt'],
]);
const filters = ['blocked', 'notResponding', 'suspended', 'silenced', 'federating', 'subscribing', 'publishing'];
const observations: SourceObservation[] = [
	{ name: 'default list', operation: 'instances', input: {} },
	{ name: 'offset first page', operation: 'instances', input: { offset: 0, limit: 2 } },
	{ name: 'offset next page', operation: 'instances', input: { offset: 2, limit: 2 } },
	{ name: 'offset end', operation: 'instances', input: { offset: 5, limit: 2 } },
	{ name: 'null filters', operation: 'instances', input: { sort: null, ...Object.fromEntries(filters.map(name => [name, null])) } },
	...[...sortFields.keys()].flatMap(sort => ['+', '-'].map(sign => ({ name: `sort ${sign}${sort}`, operation: 'instances' as const, input: { sort: sign + sort } }))),
	...filters.flatMap(filter => [true, false].map(value => ({ name: `filter ${filter} ${value}`, operation: 'instances' as const, input: { [filter]: value } }))),
	...['blocked', 'silenced'].flatMap(filter => [true, false].map(value => ({ name: `empty ${filter} ${value}`, operation: 'instances' as const, noHostRules: true, input: { [filter]: value } }))),
	...['REMOTE.TEST', 'under_', '%', '\\', '例え.TEST', 'xn--r8jz45g.test', '', 'missing'].map(host => ({ name: `list host ${host}`, operation: 'instances' as const, input: { host } })),
	{ name: 'combined filters', operation: 'instances', input: { host: 'remote.test', blocked: false, suspended: false, subscribing: true, publishing: false }, moderator: false },
	...['REMOTE.TEST', '例え.TEST', 'remote.test.', 'remote.test:3000', '', 'missing'].map(host => ({ name: `show host ${host}`, operation: 'show-instance' as const, input: { host } })),
	{ name: 'moderator list', operation: 'instances', input: { host: 'remote.test' }, moderator: true },
	{ name: 'moderator show', operation: 'show-instance', input: { host: 'remote.test' }, moderator: true },
	{ name: 'stats default', operation: 'stats', input: {} },
	{ name: 'stats limit and clamp', operation: 'stats', input: { limit: 1 }, moderator: true },
	{ name: 'peers stored suspension only', operation: 'peers', input: {} },
	...[
		{ sort: 'bad' }, { limit: 0 }, { limit: 101 }, { limit: 1.5 }, { limit: '2' },
		{ offset: -1 }, { offset: '1' }, { host: 5 }, { blocked: 'false' },
	].map(input => ({ name: `bad list ${JSON.stringify(input)}`, operation: 'instances' as const, input })),
	{ name: 'show missing parameter', operation: 'show-instance', input: {} },
	{ name: 'show null parameter', operation: 'show-instance', input: { host: null } },
	{ name: 'stats invalid limit', operation: 'stats', input: { limit: 101 } },
];
type Result = { body?: unknown; error?: { param: string; reason: string }; databaseError?: string };
type RecordedObservation = SourceObservation & { expected: Result };
let cases: RecordedObservation[] = sourceMode === 'write' ? [] : (JSON.parse(readFileSync(receipt, 'utf8')) as { cases: RecordedObservation[] }).cases;

function normalizeObservedOrder({ operation, input }: SourceObservation, body: unknown): unknown {
	if (operation === 'peers') {
		return [...body as string[]].sort();
	}
	if (operation !== 'instances' || typeof input.sort !== 'string') {
		return body;
	}
	const field = sortFields.get(input.sort.slice(1));
	if (field === undefined) {
		return body;
	}

	const rows = body as (Record<string, unknown> & { id: string })[];
	const normalized = [];
	// A tie is unordered within its contiguous group. A group appearing in the
	// wrong position must still fail the comparison.
	for (let start = 0; start < rows.length;) {
		let end = start + 1;
		while (end < rows.length && rows[end][field] === rows[start][field]) {
			end++;
		}
		normalized.push(...rows.slice(start, end).sort((a, b) => a.id.localeCompare(b.id, 'en')));
		start = end;
	}
	return normalized;
}

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let seed: Awaited<ReturnType<typeof seedRoleHttp>>;
let server: Server;
let origin: string;

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createTestLogger('instance-read-test', () => {}));
	seed = await seedRoleHttp(resources.dataSource);
	await resources.dataSource.getRepository(MiMeta).update('singleton', meta);
	await resources.dataSource.getRepository(MiInstance).insert(sample.map((row, index) => ({
		firstRetrievedAt: new Date(Date.UTC(2023, 0, index + 1)), moderationNote: `staff ${row.host}`,
		infoUpdatedAt: index === 0 ? new Date('2024-01-10') : null,
		...row,
	})));
	const local = Object.values(seed.actors).slice(0, 6);
	await resources.dataSource.getRepository(MiFollowing).insert(local.slice(1).map((actor, index) => ({
		id: seed.codec.newId(), followerId: actor.id, followeeId: local[0].id,
		followeeHost: 'outside.test', followerHost: index === 0 ? 'elsewhere.test' : null,
	})));
	await resources.meta.fetch(true);
	if (sourceMode) {
		const oracle = createInstanceSource(resources.dataSource.manager, async empty => empty ? noHostRules : meta);
		const observed: RecordedObservation[] = [];
		for (const observation of observations) {
			const result = await oracle.observe(observation);
			const expected = 'body' in result ? { body: normalizeObservedOrder(observation, result.body) } : result;
			observed.push({ ...observation, expected });
		}
		const envelope = JSON.stringify({ source: oracle.source, manifest: oracle.manifest }, null, 2);
		const output = envelope.slice(0, -2) + ',\n  "cases": [\n' + observed.map(item => '    ' + JSON.stringify(item)).join(',\n') + '\n  ]\n}\n';
		if (sourceMode === 'write') {
			writeFileSync(receipt, output);
			cases = observed;
		} else {
			expect(sourceMode).toBe('check');
			expect(readFileSync(receipt, 'utf8')).toBe(output);
		}
	}
	server = await listenHttp(createBackendHttpApp(resources, database.config), { port: 0 });
	origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}, 45_000);

afterAll(async () => {
	if (server) {
		await closeHttp(server);
	}
	await resources?.close();
	await database?.close();
});

function post(operation: string, input: object, actor?: string) {
	return fetch(`${origin}/api/federation/${operation}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', ...(actor ? { Authorization: `Bearer ${seed.actors[actor].token}` } : {}) },
		body: JSON.stringify(input),
	});
}

for (const [index, testCase] of observations.entries()) {
	test(testCase.name, async () => {
		if (testCase.noHostRules) {
			await resources.dataSource.getRepository(MiMeta).update('singleton', noHostRules);
		}
		try {
			const response = testCase.operation === 'peers'
				? await fetch(`${origin}/api/v1/instance/peers`)
				: await post(testCase.operation, testCase.input, testCase.moderator === undefined ? undefined : testCase.moderator ? 'moderator' : 'ordinary');
			const { expected: result, ...observedInput } = cases[index];
			expect(observedInput).toEqual(testCase);
			if (result.error !== undefined) {
				expect(response.status).toBe(400);
				expect(await response.json()).toMatchObject({ error: { code: 'INVALID_PARAM', info: result.error } });
			} else if (result.databaseError !== undefined) {
				expect(response.status).toBe(500);
				expect(await response.json()).toHaveProperty('error.code', 'INTERNAL_ERROR');
			} else if (result.body === null) {
				expect(response.status).toBe(204);
				expect(await response.text()).toBe('');
			} else {
				expect(response.status, await response.clone().text()).toBe(200);
				expect(normalizeObservedOrder(testCase, await response.json())).toEqual(result.body);
			}
		} finally {
			if (testCase.noHostRules) {
				await resources.dataSource.getRepository(MiMeta).update('singleton', meta);
				await resources.meta.fetch(true);
			}
		}
	});
}

test('sort comparison ignores permutations within a tie and detects interleaved ranks', () => {
	const observation: SourceObservation = { name: 'followers', operation: 'instances', input: { sort: '-followers' } };
	const first = { id: 'instance3', followersCount: 0 };
	const tied = { id: 'instance4', followersCount: 0 };
	const next = { id: 'instance1', followersCount: 1 };
	expect(normalizeObservedOrder(observation, [tied, first, next])).toEqual([first, tied, next]);
	expect(normalizeObservedOrder(observation, [tied, next, first])).not.toEqual([first, tied, next]);
});

test('public endpoint accepts authentic tokens and returns notes according to current role', async () => {
	for (const [actor, allowed] of [
		['ordinary', false], ['ordinaryNoScope', false], ['expired', false], ['moderator', true],
		['administrator', true], ['root', true], ['suspended', true], ['readScope', true],
	] as const) {
		const response = await post('show-instance', { host: 'remote.test' }, actor);
		expect(response.status, actor).toBe(200);
		expect(await response.json()).toHaveProperty('moderationNote', allowed ? 'staff remote.test' : null);
	}
	expect((await post('show-instance', { host: 1 }, 'invalid')).status).toBe(401);
});

test('anonymous GET casts scalar query values and is public-cacheable; token responses remain private', async () => {
	const list = `${origin}/api/federation/instances`;
	const response = await fetch(`${list}?limit=1&offset=1&sort=%2Bnotes&blocked=false`);
	expect(response.status).toBe(200);
	expect(response.headers.get('Cache-Control')).toBe('public, max-age=3600');
	expect(await response.json()).toEqual(await (await post('instances', { limit: 1, offset: 1, sort: '+notes', blocked: false })).json());
	const stats = await fetch(`${origin}/api/federation/stats?limit=1&i=${seed.actors.moderator.token}`);
	expect(stats.status).toBe(200);
	expect(stats.headers.get('Cache-Control')).toBe('private, max-age=0, must-revalidate');
	expect(await stats.json()).toEqual(await (await post('stats', { limit: 1 }, 'moderator')).json());
	const invalid = await fetch(`${list}?limit=foo`);
	expect(invalid.status).toBe(400);
	expect(await invalid.json()).toMatchObject({ error: { id: '0b5f1631-7c1a-41a6-b399-cce335f34d85', info: { param: 'limit', reason: 'cannot cast to integer' } } });
	expect((await fetch(`${list}?limit=1&limit=2`)).status).toBe(400);
	expect((await fetch(`${origin}/api/federation/show-instance?host=remote.test`)).status).toBe(405);
});

test('peers ignores tokens and federation setting and leaves stored hosts and suspension unchanged', async () => {
	const repository = resources.dataSource.getRepository(MiInstance);
	const before = await repository.find({ order: { id: 'ASC' } });
	const url = `${origin}/api/v1/instance/peers`;
	const response = await fetch(url, { headers: { Authorization: 'Bearer invalid-token', Origin: 'https://visitor.test' } });
	expect(response.status).toBe(200);
	expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
	expect(response.headers.get('Cache-Control')).toBe('private, max-age=0, must-revalidate');
	expect((await response.json()).sort()).toEqual(['remote.test', 'sub.remote.test']);
	expect(await repository.find({ order: { id: 'ASC' } })).toEqual(before);
	expect((await fetch(url, { method: 'HEAD' })).status).toBe(200);
	expect((await fetch(url, { method: 'POST' })).status).toBe(404);
});

test('peers PostgreSQL read failure returns a private HTTP 500', async () => {
	await resources.dataSource.query('ALTER TABLE instance RENAME TO instance_read_fault');
	try {
		const response = await fetch(`${origin}/api/v1/instance/peers`, { headers: { Origin: 'https://visitor.test' } });
		expect(response.status).toBe(500);
		expect(response.headers.get('Cache-Control')).toBe('private, max-age=0, must-revalidate');
		expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
	} finally {
		await resources.dataSource.query('ALTER TABLE instance_read_fault RENAME TO instance');
	}
});

test('peers uses the shared CORS preflight handling when the request method header is absent', async () => {
	const response = await fetch(`${origin}/api/v1/instance/peers`, {
		method: 'OPTIONS', headers: { Origin: 'https://visitor.test' },
	});
	expect(response.status).toBe(204);
});

test('empty database returns empty lists, zero totals and no peers', async () => {
	await resources.dataSource.getRepository(MiFollowing).clear();
	await resources.dataSource.getRepository(MiInstance).clear();
	expect(await (await post('instances', {})).json()).toEqual([]);
	expect(await (await post('stats', {})).json()).toEqual({
		topSubInstances: [], otherFollowersCount: 0, topPubInstances: [], otherFollowingCount: 0,
	});
	expect(await (await fetch(`${origin}/api/v1/instance/peers`)).json()).toEqual([]);
});
