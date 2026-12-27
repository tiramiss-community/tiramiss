/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { MiAccessToken, MiDriveFile, MiMeta, MiModerationLog, MiNote, MiPage, MiRole, MiRoleAssignment, MiUser } from 'backend-upstream/entities';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { assertMigrationsApplied } from '../../src/platform/database/check-migrations.js';
import { assertSchemaMatches } from '../../src/platform/database/check-schema.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { createTestLogger } from '../helpers/logger.js';
import type { Server } from 'node:http';
import type { InsertEvent } from 'typeorm';

const tokens: Record<string, string> = {
	alice: 'alicetoken123456', bob: 'bobtoken12345678', moderator: 'moderatortoken12', moved: 'movedtoken123456', frozen: 'frozentoken12345',
	writePages: 'write-pages-token', readPages: 'read-pages-app-token',
};
const directory = new URL('../../../../docs/superpowers/compatibility/page-write/', import.meta.url);
const corpusBytes = readFileSync(new URL('corpus.json', directory));
const observationPath = new URL('observations.json', directory);
const faults = {
	pageInsert: ['INSERT ON page', 'TRUE'], pageUpdate: ['UPDATE ON page', 'TRUE'], pageDelete: ['DELETE ON page', 'TRUE'],
	noteUpdate: ['UPDATE ON note', 'TRUE'], noteIncrement: ['UPDATE ON note', 'NEW."pageCount" > OLD."pageCount"'], auditInsert: ['INSERT ON moderation_log', 'TRUE'],
} as const;
const corpus = JSON.parse(corpusBytes.toString()) as {
	page: Omit<MiPage, 'updatedAt'> & { updatedAt: string };
	counts: Record<string, number>;
	cases: { id: string; operation: string; input: Record<string, unknown>; actor?: string; fail?: keyof typeof faults }[];
};
interface Result {
	status: number;
	body?: Record<string, unknown>;
	error?: Record<string, unknown>;
}
interface Observation {
	id: string;
	result: Result;
	pages: unknown[];
	counts: Record<string, number>;
	audits: unknown[];
	auditErrors: string[];
}
interface Source {
	upstreamCommit: string;
	corpusSha256: string;
	metadata: Record<string, { requireCredential: boolean; kind: string; prohibitMoved?: boolean; limit?: { duration: number; max: number } }>;
	manifest: { path: string; sha256: string }[];
	cases: Observation[];
	concurrency: { id: string; statuses: number[]; counts: Record<string, number>; auditContent?: unknown; auditCount: number; pageCount?: number; error?: Record<string, unknown>; responseContent?: unknown; storedContent?: unknown }[];
}
let expected: Source;
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Server;
let origin: string;
const createPayload = corpus.cases[0].input;

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createTestLogger('page-write'));
	const source = resources.dataSource;
	await source.getRepository(MiMeta).insert({ id: 'singleton' });
	await source.getRepository(MiUser).insert(['alice', 'bob', 'moderator', 'moved', 'frozen'].map(id => ({
		id, username: id, usernameLower: id, token: tokens[id],
		isSuspended: id === 'frozen', movedToUri: id === 'moved' ? 'https://remote.test/users/moved' : null,
	})));
	await source.getRepository(MiAccessToken).insert(['read', 'write'].map(scope => ({
		id: `${scope}Pages`, token: tokens[`${scope}Pages`], hash: tokens[`${scope}Pages`],
		userId: 'alice', permission: [`${scope}:pages`],
	})));
	await source.getRepository(MiRole).insert({ id: 'modrole', name: 'moderator', description: '', updatedAt: new Date(), lastUsedAt: new Date(), isModerator: true });
	await source.getRepository(MiRoleAssignment).insert({ id: 'modassign', userId: 'moderator', roleId: 'modrole' });
	await source.getRepository(MiNote).insert(Object.keys(corpus.counts).map(id => ({ id, userId: 'alice', visibility: 'public' })));
	await source.getRepository(MiDriveFile).insert(['cover', 'foreigncover'].map(id => ({
		id, name: `${id}.png`, userId: id === 'cover' ? 'alice' : 'bob', md5: 'f'.repeat(32),
		type: 'image/png', size: 100, url: `https://example.test/${id}.png`, isLink: false, storedInternal: false,
	})));

	const upstream = process.env.BACKEND_NEXT_UPSTREAM_PATH;
	if (upstream) {
		const sourceResult = execFileSync(process.execPath, [fileURLToPath(new URL('source-probe.mjs', directory))], {
			input: JSON.stringify({ database: database.config.database }),
			encoding: 'utf8', env: { ...process.env, UPSTREAM_ROOT: upstream }, timeout: 60000,
		});
		if (process.env.PAGE_WRITE_WRITE_OBSERVATIONS === '1') {
			writeFileSync(observationPath, sourceResult);
		} else {
			expect(JSON.parse(sourceResult)).toEqual(JSON.parse(readFileSync(observationPath, 'utf8')));
		}
	}
	expected = JSON.parse(readFileSync(observationPath, 'utf8')) as Source;
	app = createBackendHttpApp(resources, database.config);
	server = await listenHttp(app, { port: 0 });
	origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(async () => {
	if (server) {
		await closeHttp(server);
	}
	if (app) {
		await drainHttpAppWork(app);
	}
	await resources?.close();
	await database?.close();
});

beforeEach(async () => {
	const source = resources.dataSource;
	await drainHttpAppWork(app);
	await source.getRepository(MiPage).createQueryBuilder().delete().execute();
	await source.getRepository(MiModerationLog).createQueryBuilder().delete().execute();
	const page = { ...corpus.page, updatedAt: new Date(corpus.page.updatedAt) };
	await source.getRepository(MiPage).insert([page, { ...page, id: 'pageb', name: 'taken', content: [] }]);
	for (const [id, pageCount] of Object.entries(corpus.counts)) {
		await source.getRepository(MiNote).update({ id }, { pageCount });
	}
});

async function request(operation: string, body: Record<string, unknown>, actor: string | null = 'alice') {
	return fetch(`${origin}/api/pages/${operation}`, {
		method: 'POST', headers: { 'Content-Type': 'application/json', ...(actor === null ? {} : { Authorization: `Bearer ${tokens[actor]}` }) },
		body: JSON.stringify(body),
	});
}

async function state() {
	const source = resources.dataSource;
	// Observe the committed state through separate SQL and project out generated IDs and wall clock.
	const pages = await source.query(`SELECT to_jsonb(page) - 'id' - 'updatedAt' AS value FROM page ORDER BY name, "userId"`) as { value: unknown }[];
	const audits = await source.query('SELECT "userId", type, info FROM moderation_log ORDER BY id') as unknown[];
	const notes = await source.query('SELECT id, "pageCount" FROM note ORDER BY id') as { id: string; pageCount: number }[];
	return { pages: pages.map(row => row.value), counts: Object.fromEntries(notes.map(row => [row.id, row.pageCount])), audits };
}

async function error(response: Response, status: number, code: string) {
	expect(response.status).toBe(status);
	expect((await response.json()).error.code).toBe(code);
}

test('migrations and existing Page schema match in the isolated database', async () => {
	await assertMigrationsApplied(database.config.database);
	await assertSchemaMatches(database.config.database);
});

test('the source receipt binds the shared cases and original endpoint authorization metadata', () => {
	expect(expected.upstreamCommit).toBe('8e07cf085adf7009583d234a208e30436f020e26');
	expect(expected.corpusSha256).toBe(createHash('sha256').update(corpusBytes).digest('hex'));
	expect(expected.cases.map(item => item.id)).toEqual(corpus.cases.map(item => item.id));
	expect(expected.manifest.map(item => item.path)).toContain('packages/backend/src/core/PageService.ts');
	expect(expected.metadata).toEqual({
		create: { requireCredential: true, kind: 'write:pages', prohibitMoved: true, limit: { duration: 3600000, max: 10 } },
		update: { requireCredential: true, kind: 'write:pages', prohibitMoved: true, limit: { duration: 3600000, max: 300 } },
		delete: { requireCredential: true, kind: 'write:pages' },
	});
});

for (const item of corpus.cases) {
	test(`listening HTTP and PostgreSQL reproduce pinned Page state for ${item.id}`, async () => {
		const before = await state();
		const source = resources.dataSource;
		const pinned = expected.cases.find(row => row.id === item.id)!;
		const fault = item.fail && faults[item.fail];
		if (fault) {
			await source.query(`CREATE FUNCTION page_write_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture failure'; END $$`);
			await source.query(`CREATE TRIGGER page_write_failure BEFORE ${fault[0]} FOR EACH ROW WHEN (${fault[1]}) EXECUTE FUNCTION page_write_failure()`);
		}
		let response: Response;
		try {
			response = await request(item.operation, item.input, item.actor);
		} finally {
			if (fault) {
				const table = fault[0].split(' ON ')[1];
				await source.query(`DROP TRIGGER page_write_failure ON ${table}`);
				await source.query('DROP FUNCTION page_write_failure()');
			}
		}

		if (item.fail === 'auditInsert') {
			expect(pinned.result.status).toBe(204);
			expect(pinned.auditErrors).toEqual(['P0001']);
			await error(response, 500, 'INTERNAL_ERROR');
			expect(await state()).toEqual(before);
			return;
		}
		expect(response.status).toBe(pinned.result.status);
		if (pinned.result.error) {
			expect((await response.json()).error).toMatchObject(pinned.result.error);
		}
		if (pinned.result.body) {
			const page = await response.json();
			expect(page).toMatchObject(pinned.result.body);
			expect(page).not.toHaveProperty('isLiked');
			if (page.eyeCatchingImageId) {
				expect(page.eyeCatchingImage).toMatchObject({ id: 'cover', name: 'cover.png' });
			}
			const byId = await request('show', { pageId: page.id }, null);
			const byName = await request('show', { name: page.name, username: page.user.username }, null);
			expect(byId.status).toBe(200);
			expect(byName.status).toBe(200);
			expect(await byId.json()).toEqual(page);
			expect(await byName.json()).toEqual(page);
		}

		const actual = await state();
		expect(actual.pages).toEqual(pinned.pages);
		expect(actual.counts).toEqual(pinned.counts);
		if (item.id === 'delete-moderator-count-failure') {
			expect(pinned.audits).toHaveLength(1);
			expect(actual.audits).toEqual([]);
		} else {
			expect(actual.audits).toEqual(pinned.audits);
		}
	});
}

test('moderator deletion records the Page author ID and distinct username', async () => {
	const source = resources.dataSource;
	const pages = source.getRepository(MiPage);
	await source.getRepository(MiUser).insert({ id: 'pageowner', username: 'page_author', usernameLower: 'page_author' });
	await pages.update('pagea', { userId: 'pageowner' });

	expect((await request('delete', { pageId: 'pagea' }, 'moderator')).status).toBe(204);
	expect(await pages.existsBy({ id: 'pagea' })).toBe(false);
	expect((await state()).audits).toMatchObject([{
		userId: 'moderator', type: 'deletePage',
		info: { pageId: 'pagea', pageUserId: 'pageowner', pageUserUsername: 'page_author', page: { userId: 'pageowner' } },
	}]);
});

const legacyContent = [{ type: 'section', children: [{ type: 'input', inputType: 'number', default: '12px' }, { type: 'input', inputType: 'text' }] }, { type: 'note', note: 'notea' }];
const migratedContent = [{ type: 'section', children: [{ type: 'numberInput', inputType: 'number', default: 12 }, { type: 'textInput', inputType: 'text' }] }, { type: 'note', note: 'notea' }];
const malformedContent = [{ type: 'section', children: 'abc' }, { type: 'section', children: { a: 1 } }, { type: 'section', children: [null, { type: 'input', inputType: 'text' }] }];
const migratedMalformedContent = [{ type: 'section', children: 'abc' }, { type: 'section', children: { a: 1 } }, { type: 'section', children: [null, { type: 'textInput', inputType: 'text' }] }];

async function storeContent(content: unknown) {
	await resources.dataSource.query('UPDATE page SET content = $1 WHERE id = $2', [JSON.stringify(content), 'pagea']);
}

test('created and updated Pages are stored with legacy blocks already migrated', async () => {
	const pages = resources.dataSource.getRepository(MiPage);
	const created = await request('create', { ...createPayload, content: legacyContent });
	expect(created.status).toBe(200);
	const page = await created.json();
	expect(page.content).toEqual(migratedContent);
	expect((await pages.findOneByOrFail({ id: page.id })).content).toEqual(migratedContent);

	expect((await request('update', { pageId: 'pagea', content: legacyContent })).status).toBe(204);
	expect((await pages.findOneByOrFail({ id: 'pagea' })).content).toEqual(migratedContent);
});

test('updating without content leaves the stored legacy content as it is', async () => {
	const pages = resources.dataSource.getRepository(MiPage);
	await storeContent(legacyContent);
	expect((await request('update', { pageId: 'pagea', title: 'Changed' })).status).toBe(204);
	expect(await pages.findOneByOrFail({ id: 'pagea' })).toMatchObject({ title: 'Changed', content: legacyContent });
});

test('a legacy number default whose conversion throws is kept, and the Page is displayed', async () => {
	await storeContent([{ type: 'input', inputType: 'number', default: { toString: 1 } }, { type: 'input', inputType: 'text' }]);
	const migrated = [{ type: 'numberInput', inputType: 'number', default: { toString: 1 } }, { type: 'textInput', inputType: 'text' }];
	const response = await request('show', { pageId: 'pagea' }, null);
	expect(response.status).toBe(200);
	expect((await response.json()).content).toEqual(migrated);
	expect((await resources.dataSource.getRepository(MiPage).findOneByOrFail({ id: 'pagea' })).content).toEqual(migrated);
});

test('a character that jsonb rejects does not fail creation or update when the number conversion drops it', async () => {
	const pages = resources.dataSource.getRepository(MiPage);
	const content = [{ type: 'input', inputType: 'number', default: '12\u0000' }];
	const migrated = [{ type: 'numberInput', inputType: 'number', default: 12 }];
	const created = await request('create', { ...createPayload, content });
	expect(created.status).toBe(200);
	const page = await created.json();
	expect(page.content).toEqual(migrated);
	expect((await pages.findOneByOrFail({ id: page.id })).content).toEqual(migrated);

	expect((await request('update', { pageId: 'pagea', content })).status).toBe(204);
	expect((await pages.findOneByOrFail({ id: 'pagea' })).content).toEqual(migrated);
});

test('content of an unexpected shape is created, updated and deleted while only its display fails', async () => {
	const pages = resources.dataSource.getRepository(MiPage);
	await error(await request('create', { ...createPayload, content: malformedContent }), 500, 'INTERNAL_ERROR');
	expect((await pages.findOneByOrFail({ name: 'new', userId: 'alice' })).content).toEqual(migratedMalformedContent);

	expect((await request('update', { pageId: 'pagea', content: malformedContent })).status).toBe(204);
	expect((await pages.findOneByOrFail({ id: 'pagea' })).content).toEqual(migratedMalformedContent);

	await storeContent(malformedContent);
	await error(await request('show', { pageId: 'pagea' }, null), 500, 'INTERNAL_ERROR');
	expect((await pages.findOneByOrFail({ id: 'pagea' })).content).toEqual(migratedMalformedContent);
	expect((await request('delete', { pageId: 'pagea' })).status).toBe(204);
	expect(await pages.existsBy({ id: 'pagea' })).toBe(false);
});

test('moderator deletion records the Page exactly as stored, and still counts its Notes down', async () => {
	await storeContent(legacyContent);
	const [stored] = await resources.dataSource.query(`SELECT to_jsonb(page) - 'updatedAt' AS value FROM page WHERE id = 'pagea'`) as { value: object }[];
	const { counts } = await state();
	expect((await request('delete', { pageId: 'pagea' }, 'moderator')).status).toBe(204);
	const after = await state();
	expect(after.audits).toMatchObject([{ type: 'deletePage', info: { page: { ...stored.value, updatedAt: corpus.page.updatedAt } } }]);
	expect(after.counts).toEqual({ ...counts, notea: counts.notea - 1 });
});

test('a failed Note count keeps the created Page migrated and rolls back updates and deletions of legacy content', async () => {
	const source = resources.dataSource;
	const pages = source.getRepository(MiPage);
	await storeContent(legacyContent);
	await source.query(`CREATE FUNCTION page_write_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture failure'; END $$`);
	await source.query('CREATE TRIGGER page_write_failure BEFORE UPDATE ON note FOR EACH ROW EXECUTE FUNCTION page_write_failure()');
	try {
		await error(await request('create', { ...createPayload, content: legacyContent }), 500, 'INTERNAL_ERROR');
		await error(await request('update', { pageId: 'pagea', title: 'Changed', content: [] }), 500, 'INTERNAL_ERROR');
		await error(await request('delete', { pageId: 'pagea' }), 500, 'INTERNAL_ERROR');
	} finally {
		await source.query('DROP TRIGGER page_write_failure ON note');
		await source.query('DROP FUNCTION page_write_failure()');
	}
	expect((await pages.findOneByOrFail({ name: 'new', userId: 'alice' })).content).toEqual(migratedContent);
	expect(await pages.findOneByOrFail({ id: 'pagea' })).toMatchObject({ title: corpus.page.title, content: legacyContent });
	expect((await state()).counts).toEqual(corpus.counts);
});

test('write:pages tokens enforce scope, freeze and move precedence without preventing a moved owner deleting', async () => {
	await error(await request('create', createPayload, null), 401, 'CREDENTIAL_REQUIRED');
	await error(await request('create', {}, 'readPages'), 403, 'PERMISSION_DENIED');
	await error(await request('update', { pageId: 'pagea' }, 'readPages'), 403, 'PERMISSION_DENIED');
	await error(await request('delete', { pageId: 'pagea' }, 'readPages'), 403, 'PERMISSION_DENIED');
	await error(await request('create', {}, 'frozen'), 403, 'YOUR_ACCOUNT_SUSPENDED');
	await error(await request('create', {}, 'moved'), 403, 'YOUR_ACCOUNT_MOVED');
	await error(await request('update', {}, 'moved'), 403, 'YOUR_ACCOUNT_MOVED');

	const source = resources.dataSource;
	await source.getRepository(MiPage).update('pageb', { userId: 'moved' });
	expect((await request('delete', { pageId: 'pageb' }, 'moved')).status).toBe(204);
	const created = await request('create', createPayload, 'writePages');
	expect(created.status).toBe(200);
	const { id: pageId } = await created.json();
	expect((await request('update', { pageId, summary: 'app update' }, 'writePages')).status).toBe(204);
	expect((await request('delete', { pageId }, 'writePages')).status).toBe(204);
	expect((await state()).audits).toEqual([]);
});

async function waitOn(needle: string, count: number) {
	const deadline = Date.now() + 5000;
	while (Date.now() < deadline) {
		const rows = await resources.dataSource.query(
			"SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE $1",
			[`%${needle}%`],
		) as unknown[];
		if (rows.length >= count) {
			return;
		}
		await setTimeout(10);
	}
	throw new Error(`Expected ${count} blocked PostgreSQL statements matching ${needle}`);
}

for (const next of ['update', 'delete'] as const) {
	test(`parallel update then ${next} observes fresh Page content after the row lock`, async () => {
		const source = resources.dataSource;
		const lock = source.createQueryRunner();
		const pending: Promise<Response>[] = [];
		await lock.connect();
		await lock.startTransaction();
		try {
			await lock.query("SELECT id FROM page WHERE id = 'pagea' FOR UPDATE");
			pending.push(request('update', { pageId: 'pagea', content: [{ type: 'note', note: 'notec' }] }));
			await waitOn('FOR NO KEY UPDATE', 1);
			const change = next === 'update' ? { content: [{ type: 'note', note: 'noteb' }] } : {};
			pending.push(request(next, { pageId: 'pagea', ...change }, next === 'delete' ? 'moderator' : 'alice'));
			await waitOn(next === 'delete' ? 'FOR UPDATE' : 'FOR NO KEY UPDATE', next === 'delete' ? 1 : 2);
		} finally {
			await lock.rollbackTransaction();
			await lock.release();
			await Promise.allSettled(pending);
		}
		const pinned = expected.concurrency.find(row => row.id === `update-${next}`)!;
		expect((await Promise.all(pending)).map(response => response.status)).toEqual(pinned.statuses);
		const actual = await state();
		expect(actual.counts).toEqual(pinned.counts);
		expect(actual.audits).toHaveLength(pinned.auditCount);
		if (next === 'update') {
			expect(await source.getRepository(MiPage).findOneBy({ id: 'pagea' })).toMatchObject({ content: [{ type: 'note', note: 'noteb' }] });
		} else {
			expect(await source.getRepository(MiPage).findOneBy({ id: 'pagea' })).toBeNull();
			expect((await state()).audits).toMatchObject([{
				userId: 'moderator', type: 'deletePage', info: { page: { content: pinned.auditContent } },
			}]);
		}
	});
}

test('created Page is publicly readable while its separate counter write waits, and still blocks duplicate creation', async () => {
	const lock = resources.dataSource.createQueryRunner();
	await lock.connect();
	await lock.startTransaction();
	const pending: Promise<Response>[] = [];
	try {
		await lock.query("SELECT id FROM note WHERE id = 'noteb' FOR UPDATE");
		pending.push(request('create', createPayload));
		await waitOn('UPDATE "note"', 1);
		const show = await request('show', { name: 'new', username: 'alice' }, null);
		expect(show.status).toBe(200);
		expect((await state()).counts).toEqual(corpus.counts);
		await error(await request('create', createPayload), 400, 'NAME_ALREADY_EXISTS');
	} finally {
		await lock.rollbackTransaction();
		await lock.release();
		await Promise.allSettled(pending);
	}
	expect((await pending[0]).status).toBe(200);
	expect((await state()).counts).toEqual({ notea: 3, noteb: 2, notec: 1 });
});

test('parallel same-owner creation preserves the pinned unique-constraint race and increments only once', async () => {
	const source = resources.dataSource;
	const lock = source.createQueryRunner();
	const pending: Promise<Response>[] = [];
	await lock.connect();
	await lock.startTransaction();
	try {
		await lock.query('LOCK TABLE page IN SHARE MODE');
		pending.push(request('create', createPayload), request('create', createPayload));
		await waitOn('INSERT INTO "page"', 2);
	} finally {
		await lock.rollbackTransaction();
		await lock.release();
		await Promise.allSettled(pending);
	}
	const pinned = expected.concurrency.find(row => row.id === 'same-name-create')!;
	const responses = await Promise.all(pending);
	expect(responses.map(response => response.status).sort()).toEqual(pinned.statuses);
	await error(responses.find(response => response.status === 500)!, 500, 'INTERNAL_ERROR');
	expect(await source.getRepository(MiPage).countBy({ name: 'new', userId: 'alice' })).toBe(1);
	expect((await state()).counts).toEqual(pinned.counts);
});

test('a real concurrent create committed between the pinned name checks returns the duplicate error', async () => {
	const source = resources.dataSource;
	const pages = source.getRepository(MiPage);
	const existsBy = pages.existsBy.bind(pages);
	let notifyLookup!: () => void;
	let resumeLookup!: () => void;
	const firstLookup = new Promise<void>(resolve => {
		notifyLookup = resolve;
	});
	const resume = new Promise<void>(resolve => {
		resumeLookup = resolve;
	});
	let captured = false;
	const pause = vi.spyOn(pages, 'existsBy').mockImplementation(async conditions => {
		const exists = await existsBy(conditions);
		if (!captured) {
			captured = true;
			expect(exists).toBe(false);
			notifyLookup();
			await resume;
		}
		return exists;
	});

	const delayed = request('create', createPayload);
	let winner: Response;
	try {
		await Promise.race([
			firstLookup,
			delayed.then(response => {
				throw new Error(`First request finished before the lookup with ${response.status}`);
			}),
		]);
		winner = await request('create', createPayload);
	} finally {
		resumeLookup();
		await delayed;
		pause.mockRestore();
	}
	const rejected = await delayed;
	const pinned = expected.concurrency.find(row => row.id === 'same-name-between-lookups')!;
	expect([winner.status, rejected.status]).toEqual(pinned.statuses);
	expect((await rejected.json()).error).toMatchObject(pinned.error!);
	expect(await pages.countBy({ name: 'new', userId: 'alice' })).toBe(pinned.pageCount);
	expect((await state()).counts).toEqual(pinned.counts);
});

test('a real update committed after the create insert changes the pinned reread and Note counts', async () => {
	const source = resources.dataSource;
	const initialContent = [{ type: 'note', note: 'notea' }];
	const updatedContent = [{ type: 'note', note: 'noteb' }];
	let notifyInsert!: (id: string) => void;
	let resumeInsert!: () => void;
	const inserted = new Promise<string>(resolve => {
		notifyInsert = resolve;
	});
	const resume = new Promise<void>(resolve => {
		resumeInsert = resolve;
	});
	const pause = {
		listenTo: () => MiPage,
		async afterInsert(event: InsertEvent<MiPage>) {
			notifyInsert(event.entity.id);
			await resume;
		},
	};
	source.subscribers.push(pause);

	const creating = request('create', { ...createPayload, content: initialContent });
	let pageId: string;
	let updated: Response;
	try {
		pageId = await Promise.race([
			inserted,
			creating.then(response => {
				throw new Error(`Create finished before the insert checkpoint with ${response.status}`);
			}),
		]);
		updated = await request('update', { pageId, content: updatedContent });
	} finally {
		resumeInsert();
		await Promise.allSettled([creating]);
		source.subscribers.splice(source.subscribers.indexOf(pause), 1);
	}
	const created = await creating;
	const pinned = expected.concurrency.find(row => row.id === 'create-update-after-insert')!;
	expect([created.status, updated.status]).toEqual(pinned.statuses);
	expect((await created.json()).content).toEqual(pinned.responseContent);
	expect((await source.getRepository(MiPage).findOneByOrFail({ id: pageId })).content).toEqual(pinned.storedContent);
	expect((await state()).counts).toEqual(pinned.counts);
});

test('production quotas enforce the pinned create and update limits and keep deletion separate', async () => {
	const originalOrigin = origin;
	vi.stubEnv('NODE_ENV', 'production');
	const quotaApp = createBackendHttpApp(resources, database.config);
	vi.unstubAllEnvs();
	const quotaServer = await listenHttp(quotaApp, { port: 0 });
	origin = `http://127.0.0.1:${(quotaServer.address() as { port: number }).port}`;
	try {
		for (let i = 0; i < expected.metadata.create.limit!.max; i++) {
			await error(await request('create', {}), 400, 'INVALID_PARAM');
		}
		const limited = await request('create', createPayload);
		await error(limited, 429, 'RATE_LIMIT_EXCEEDED');
		expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);
		for (let i = 0; i < expected.metadata.update.limit!.max; i++) {
			expect((await request('update', { pageId: 'pagea' })).status).toBe(204);
		}
		const updateLimited = await request('update', { pageId: 'pagea', title: 'Rate limited' });
		await error(updateLimited, 429, 'RATE_LIMIT_EXCEEDED');
		expect(Number(updateLimited.headers.get('Retry-After'))).toBeGreaterThan(0);
		expect((await resources.dataSource.getRepository(MiPage).findOneByOrFail({ id: 'pagea' })).title).toBe(corpus.page.title);
		expect((await request('delete', { pageId: 'pagea' })).status).toBe(204);
	} finally {
		origin = originalOrigin;
		await closeHttp(quotaServer);
		await drainHttpAppWork(quotaApp);
	}
});
