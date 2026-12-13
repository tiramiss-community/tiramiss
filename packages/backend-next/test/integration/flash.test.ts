/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test } from 'vitest';
import { MiAccessToken, MiEmoji, MiFlash, MiFlashLike, MiModerationLog, MiRole, MiRoleAssignment, MiUser } from 'backend-upstream/entities';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { assertMigrationsApplied } from '../../src/platform/database/check-migrations.js';
import { assertSchemaMatches } from '../../src/platform/database/check-schema.js';
import { createTestLogger as createLogger } from '../helpers/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { createTestDatabase } from '../helpers/database.js';
import corpus from '../../../../docs/superpowers/compatibility/flash/corpus.json' with { type: 'json' };
import observations from '../../../../docs/superpowers/compatibility/flash/observations.json' with { type: 'json' };
import type { Server } from 'node:http';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Server;
let url: string;
const logged: string[] = [];
const tokens = { alice: 'alicetoken123456', bob: 'bobtoken12345678', moderator: 'moderatortoken12' };
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('flash-test', line => {
		logged.push(line);
	}));
	await resources.dataSource.getRepository(MiUser).insert(Object.entries(tokens).map(([id, token]) => ({ id, username: id, usernameLower: id, token })));
	await resources.dataSource.getRepository(MiRole).insert({ id: 'modrole', name: 'moderator', description: '', updatedAt: new Date(), lastUsedAt: new Date(), isModerator: true });
	await resources.dataSource.getRepository(MiRoleAssignment).insert({ id: 'modassign', userId: 'moderator', roleId: 'modrole' });
	await resources.dataSource.getRepository(MiAccessToken).insert([
		{ id: 'writeflash', userId: 'alice', token: 'flashwritetoken', hash: 'flashwritetoken', permission: ['write:flash'] },
		{ id: 'readflash', userId: 'alice', token: 'flashreadtoken', hash: 'flashreadtoken', permission: ['read:flash'] },
	]);
	app = createBackendHttpApp(resources, database.config);
	server = await listenHttp(app, { port: 0 });
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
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

async function request(operation: string, input: object, token: string | null = tokens.alice, headers: Record<string, string> = {}) {
	return fetch(`${url}/api/flash/${operation}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ i: token, ...input }) });
}

async function reset() {
	await drainHttpAppWork(app);
	await resources.dataSource.getRepository(MiFlash).createQueryBuilder().delete().execute();
	await resources.dataSource.getRepository(MiModerationLog).createQueryBuilder().delete().execute();
	await resources.dataSource.getRepository(MiFlash).insert({ ...corpus.row, visibility: 'private', updatedAt: new Date(corpus.row.updatedAt) });
}

for (const item of corpus.cases) {
	const sample = item as typeof item & { fail?: string; actor?: string | null; liked?: boolean };
	if (sample.fail || 'storedChange' in item) {
		continue;
	}
	test(`listening HTTP and persisted PostgreSQL match source: ${item.id}`, async () => {
		await reset();
		if (sample.liked) {
			await resources.dataSource.getRepository(MiFlashLike).insert({ id: 'like', flashId: 'flash', userId: 'bob' });
		}
		const actor = sample.actor === undefined ? 'alice' : sample.actor;
		const response = await request(item.operation, item.input, actor ? tokens[actor as keyof typeof tokens] : null);
		const expected = observations.cases.find(row => row.id === item.id)! as { error?: { code: string; id?: string }; result?: Record<string, unknown>; rows: Record<string, unknown>[]; audits: unknown[] };
		if (expected.error) {
			expect(response.status).toBe(400);
			expect((await response.json()).error).toMatchObject(expected.error);
		} else if (expected.result) {
			expect(response.status).toBe(200);
			const result = await response.json();
			expect(result).not.toHaveProperty('permissions');
			const { user, createdAt, updatedAt, id, ...rest } = result;
			const { user: _, createdAt: _c, updatedAt: _u, id: _i, ...wanted } = expected.result;
			expect(rest).toEqual(wanted);
			expect(user.id).toBe('alice');
			expect(createdAt).toBe(new Date(createIdCodec('aidx').createdAtFromId(id)).toISOString());
			expect(Number.isFinite(Date.parse(updatedAt))).toBe(true);
		} else {
			expect(response.status).toBe(204);
			expect(await response.text()).toBe('');
		}
		await drainHttpAppWork(app);
		const rows = await resources.dataSource.getRepository(MiFlash).find();
		const normalized = rows.map(row => ({ ...row, id: row.id === 'flash' ? row.id : corpus.newId, updatedAt: row.id === 'flash' && (item.operation !== 'update' || expected.error) ? row.updatedAt.toISOString() : corpus.time }));
		expect(JSON.parse(JSON.stringify(normalized))).toEqual(expected.rows);
		const audits = await resources.dataSource.getRepository(MiModerationLog).find();
		expect(audits.map(log => ({ actorId: log.userId, type: log.type, info: log.info }))).toEqual(expected.audits);
		if (item.operation === 'delete' && !expected.error) {
			expect(await resources.dataSource.getRepository(MiFlashLike).count()).toBe(0);
		}
	});
}

test('credentials, scopes, suspension, moved-account precedence and guest private visibility', async () => {
	await reset();
	for (const [token, code] of [[null, 'CREDENTIAL_REQUIRED'], ['invalidtoken', 'AUTHENTICATION_FAILED'], ['flashreadtoken', 'PERMISSION_DENIED']] as const) {
		expect((await (await request('create', {}, token)).json()).error.code).toBe(code);
	}
	const users = resources.dataSource.getRepository(MiUser);
	await users.update('alice', { isSuspended: true, movedToUri: 'https://remote.test/user' });
	try {
		expect((await (await request('create', {}, 'flashreadtoken')).json()).error.code).toBe('YOUR_ACCOUNT_SUSPENDED');
		expect((await request('show', { flashId: 'flash' })).status).toBe(200);
		await users.update('alice', { isSuspended: false });
		expect((await (await request('create', {}, 'flashreadtoken')).json()).error.code).toBe('YOUR_ACCOUNT_MOVED');
		expect((await (await request('update', {}, 'flashreadtoken')).json()).error.code).toBe('YOUR_ACCOUNT_MOVED');
		expect((await request('delete', { flashId: 'flash' })).status).toBe(204);
	} finally {
		await users.update('alice', { isSuspended: false, movedToUri: null });
	}
	const create = await request('create', { title: 'scoped', summary: '', script: '', permissions: [] }, 'flashwritetoken');
	expect(create.status).toBe(200);
	const result = await create.json();
	const show = await request('show', { flashId: result.id }, 'flashreadtoken');
	expect((await show.json()).isLiked).toBe(false);
});

test('database lengths reject oversized saves without changing the previous row', async () => {
	await reset();
	for (const [key, max] of [['title', 256], ['summary', 1024], ['script', 65536]] as const) {
		const values = { title: '', summary: '', script: '', permissions: [] };
		values[key] = 'x'.repeat(max);
		expect((await request('create', values)).status).toBe(200);
		values[key] += 'x';
		expect((await request('create', values)).status).toBe(500);
		expect((await request('update', { flashId: 'flash', [key]: values[key] })).status).toBe(500);
	}
	expect(await resources.dataSource.getRepository(MiFlash).findOneByOrFail({ id: 'flash' })).toMatchObject({ ...corpus.row, updatedAt: new Date(corpus.row.updatedAt) });
});

test('delete rejection preserves both Flash and its likes and writes no audit', async () => {
	await reset();
	await resources.dataSource.getRepository(MiFlashLike).insert({ id: 'like', userId: 'bob', flashId: 'flash' });
	await resources.dataSource.query('CREATE FUNCTION reject_flash_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION \'delete unavailable\'; END $$');
	await resources.dataSource.query('CREATE TRIGGER reject_flash_delete BEFORE DELETE ON flash FOR EACH ROW EXECUTE FUNCTION reject_flash_delete()');
	try {
		expect((await request('delete', { flashId: 'flash' }, tokens.moderator)).status).toBe(500);
	} finally {
		await resources.dataSource.query('DROP TRIGGER reject_flash_delete ON flash'); await resources.dataSource.query('DROP FUNCTION reject_flash_delete()');
	}
	expect(await resources.dataSource.getRepository(MiFlash).countBy({ id: 'flash' })).toBe(1);
	expect(await resources.dataSource.getRepository(MiFlashLike).count()).toBe(1);
	expect(await resources.dataSource.getRepository(MiModerationLog).count()).toBe(0);
});

test('audit failure leaves moderator deletion committed and is drained at HTTP shutdown boundary', async () => {
	await reset();
	await resources.dataSource.query('CREATE FUNCTION reject_flash_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION \'audit unavailable\'; END $$');
	await resources.dataSource.query('CREATE TRIGGER reject_flash_audit BEFORE INSERT ON moderation_log FOR EACH ROW EXECUTE FUNCTION reject_flash_audit()');
	try {
		expect((await request('delete', { flashId: 'flash' }, tokens.moderator)).status).toBe(204);
		await drainHttpAppWork(app);
		expect(await resources.dataSource.getRepository(MiFlash).count()).toBe(0);
		expect(await resources.dataSource.getRepository(MiModerationLog).count()).toBe(0);
		expect(logged.some(line => line.includes('flash.audit-failed'))).toBe(true);
	} finally {
		await resources.dataSource.query('DROP TRIGGER reject_flash_audit ON moderation_log'); await resources.dataSource.query('DROP FUNCTION reject_flash_audit()');
	}
});

test('moderator deletion records the Flash author ID and distinct username', async () => {
	await reset();
	const source = resources.dataSource;
	const flashes = source.getRepository(MiFlash);
	await source.getRepository(MiUser).insert({ id: 'flashowner', username: 'flash_author', usernameLower: 'flash_author' });
	await flashes.update('flash', { userId: 'flashowner' });

	expect((await request('delete', { flashId: 'flash' }, tokens.moderator)).status).toBe(204);
	await drainHttpAppWork(app);
	expect(await flashes.existsBy({ id: 'flash' })).toBe(false);
	const logs = await source.getRepository(MiModerationLog).find();
	expect(logs).toMatchObject([{
		userId: 'moderator', type: 'deleteFlash',
		info: { flashId: 'flash', flashUserId: 'flashowner', flashUserUsername: 'flash_author', flash: { userId: 'flashowner' } },
	}]);
});

test('a rendering failure after create retains the inserted row', async () => {
	await reset();
	await resources.dataSource.query('ALTER TABLE emoji RENAME TO emoji_unavailable');
	await resources.dataSource.getRepository(MiUser).update('alice', { host: 'remote.test', emojis: ['custom'] });
	try {
		expect((await request('create', { title: 'retained', summary: '', script: '', permissions: [] })).status).toBe(500);
		expect(await resources.dataSource.getRepository(MiFlash).countBy({ title: 'retained' })).toBe(1);
	} finally {
		await resources.dataSource.getRepository(MiUser).update('alice', { host: null, emojis: [] }); await resources.dataSource.query('ALTER TABLE emoji_unavailable RENAME TO emoji');
	}
});

test('Flash entities match the migrated upstream schema and retain upstream foreign-key cascades', async () => {
	await assertMigrationsApplied(database.config.database);
	await assertSchemaMatches(database.config.database);
	await reset();
	await resources.dataSource.getRepository(MiFlashLike).insert({ id: 'like', userId: 'bob', flashId: 'flash' });
	await expect(resources.dataSource.getRepository(MiFlashLike).insert({ id: 'duplicate', userId: 'bob', flashId: 'flash' })).rejects.toThrow();
	await resources.dataSource.getRepository(MiUser).insert({ id: 'temporary', username: 'temporary', usernameLower: 'temporary' });
	await resources.dataSource.getRepository(MiFlash).insert({ ...corpus.row, id: 'tempflash', userId: 'temporary', visibility: 'public', updatedAt: new Date() });
	await resources.dataSource.getRepository(MiUser).delete('temporary');
	expect(await resources.dataSource.getRepository(MiFlash).countBy({ id: 'tempflash' })).toBe(0);
});

test('production rate windows are endpoint-specific and consume invalid requests before suspension and scope', async () => {
	const previous = process.env.NODE_ENV;
	process.env.NODE_ENV = 'production';
	let rateServer: Server | undefined;
	const originalUrl = url;
	try {
		const rateApp = createBackendHttpApp(resources, database.config);
		rateServer = await listenHttp(rateApp, { port: 0 });
		url = `http://127.0.0.1:${(rateServer.address() as { port: number }).port}`;
		for (const [operation, max] of [['create', 10], ['update', 300]] as const) {
			for (let i = 0; i < max; i++) {
				expect((await request(operation, {})).status).toBe(400);
			}
			const response = await request(operation, {}, 'flashreadtoken');
			expect(response.status).toBe(429);
			expect((await response.json()).error.code).toBe('RATE_LIMIT_EXCEEDED');
			expect(Number(response.headers.get('Retry-After'))).toBeGreaterThan(0);
		}
		await drainHttpAppWork(rateApp);
	} finally {
		url = originalUrl;
		if (rateServer) {
			await closeHttp(rateServer);
		}
		if (previous === undefined) {
			delete process.env.NODE_ENV;
		} else {
			process.env.NODE_ENV = previous;
		}
	}
});

test('an owner lookup failure after moderator deletion returns an error without restoring the deleted Flash', async () => {
	await reset();
	await resources.dataSource.getRepository(MiUser).insert({ id: 'goneowner', username: 'goneowner', usernameLower: 'goneowner' });
	await resources.dataSource.getRepository(MiFlash).insert({ ...corpus.row, id: 'goneflash', userId: 'goneowner', visibility: 'private', updatedAt: new Date() });
	await resources.dataSource.query('CREATE FUNCTION remove_flash_owner() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.id = \'goneflash\' THEN DELETE FROM "user" WHERE id = OLD."userId"; END IF; RETURN OLD; END $$');
	await resources.dataSource.query('CREATE TRIGGER remove_flash_owner AFTER DELETE ON flash FOR EACH ROW EXECUTE FUNCTION remove_flash_owner()');
	try {
		expect((await request('delete', { flashId: 'goneflash' }, tokens.moderator)).status).toBe(500);
		await drainHttpAppWork(app);
		expect(await resources.dataSource.getRepository(MiFlash).countBy({ id: 'goneflash' })).toBe(0);
		expect(await resources.dataSource.getRepository(MiModerationLog).count()).toBe(0);
	} finally {
		await resources.dataSource.query('DROP TRIGGER remove_flash_owner ON flash');
		await resources.dataSource.query('DROP FUNCTION remove_flash_owner()');
	}
});

test('anonymous reads do not query likes while authenticated like-reader failures return an error', async () => {
	await reset();
	await resources.dataSource.query('ALTER TABLE flash_like RENAME TO flash_like_unavailable');
	try {
		expect((await request('show', { flashId: 'flash' }, null)).status).toBe(200);
		expect((await request('show', { flashId: 'flash' }, tokens.bob)).status).toBe(500);
		expect(await resources.dataSource.getRepository(MiFlash).countBy({ id: 'flash' })).toBe(1);
	} finally {
		await resources.dataSource.query('ALTER TABLE flash_like_unavailable RENAME TO flash_like');
	}
});

test('existing local and remote authors retain host-qualified and empty-URL UserLite emojis', async () => {
	await reset();
	await resources.dataSource.getRepository(MiEmoji).insert([
		{ id: 'flashremoteemoji', name: 'remote', host: 'else.test', originalUrl: 'https://else.test/original', publicUrl: 'https://else.test/public', type: 'image/png' },
		{ id: 'flashemptyemoji', name: 'empty', host: 'else.test', originalUrl: '', publicUrl: '', type: 'image/png' },
		{ id: 'flashplainemoji', name: 'plain', host: 'remote.test', originalUrl: 'https://remote.test/plain', publicUrl: '', type: 'image/png' },
	]);
	try {
		for (const sample of corpus.emojiCases) {
			const host = sample.host;
			await resources.dataSource.getRepository(MiUser).update('alice', { host, emojis: sample.names });
			const response = await request('show', { flashId: 'flash' }, null);
			expect(response.status).toBe(200);
			expect((await response.json()).user.emojis).toEqual(observations.emojiCases.find(row => row.id === sample.id)!.emojis);
		}
	} finally {
		await resources.dataSource.getRepository(MiUser).update('alice', { host: null, emojis: [] });
		await resources.dataSource.getRepository(MiEmoji).delete(['flashremoteemoji', 'flashemptyemoji', 'flashplainemoji']);
	}
});

test('production guest Flash quotas use trusted client IP before credential denial and can be disabled', async () => {
	const previous = process.env.NODE_ENV;
	const originalUrl = url;
	process.env.NODE_ENV = 'production';
	try {
		for (const configured of [undefined, false]) {
			const enabled = configured !== false;
			const guestApp = createBackendHttpApp(resources, { ...database.config, trustProxy: true, enableIpRateLimit: configured });
			const guestServer = await listenHttp(guestApp, { port: 0 });
			url = `http://127.0.0.1:${(guestServer.address() as { port: number }).port}`;
			try {
				for (let i = 0; i < 11; i++) {
					const response = await request('create', {}, null, { 'X-Forwarded-For': '198.51.100.23' });
					const expected = observations.guestRateCases.find(row => row.id === (enabled ? 'guest-create-ipv4' : 'guest-disabled'))!.errors[i];
					expect(response.status).toBe(expected === 'RATE_LIMIT_EXCEEDED' ? 429 : 401);
					expect((await response.json()).error.code).toBe(expected);
				}
				if (enabled) {
					expect((await request('create', {}, null, { 'X-Forwarded-For': '198.51.100.24' })).status).toBe(401);
					for (let i = 0; i < 10; i++) {
						expect((await request('create', {}, 'invalidtoken', { 'X-Forwarded-For': '198.51.100.25' })).status).toBe(401);
					}
					expect((await request('create', {}, null, { 'X-Forwarded-For': '198.51.100.25' })).status).toBe(401);
					for (let i = 0; i < 10; i++) {
						expect((await request('create', {}, null, { 'X-Forwarded-For': '2001:db8:423::1' })).status).toBe(401);
					}
					expect((await request('create', {}, null, { 'X-Forwarded-For': '2001:db8:423::2' })).status).toBe(429);
					expect((await request('create', {}, null, { 'X-Forwarded-For': '2001:db8:424::1' })).status).toBe(401);
					for (let i = 0; i < 300; i++) {
						expect((await request('update', {}, null, { 'X-Forwarded-For': '198.51.100.23' })).status).toBe(401);
					}
					expect((await request('update', {}, null, { 'X-Forwarded-For': '198.51.100.23' })).status).toBe(429);
					expect((await request('delete', {}, null, { 'X-Forwarded-For': '198.51.100.23' })).status).toBe(401);
					expect((await request('create', { title: 'user quota', summary: '', script: '', permissions: [] }, tokens.bob, { 'X-Forwarded-For': '198.51.100.23' })).status).toBe(200);
				}
			} finally {
				await closeHttp(guestServer);
			}
		}
		const untrustedApp = createBackendHttpApp(resources, { ...database.config, trustProxy: false });
		const untrustedServer = await listenHttp(untrustedApp, { port: 0 });
		url = `http://127.0.0.1:${(untrustedServer.address() as { port: number }).port}`;
		try {
			for (let i = 0; i < 11; i++) {
				expect((await request('create', {}, null, { 'X-Forwarded-For': `198.51.100.${100 + i}` })).status).toBe(i === 10 ? 429 : 401);
			}
		} finally {
			await closeHttp(untrustedServer);
		}
	} finally {
		url = originalUrl;
		if (previous === undefined) {
			delete process.env.NODE_ENV;
		} else {
			process.env.NODE_ENV = previous;
		}
	}
});

test('create returns the saved database row after insert triggers, and failed refetch retains the insert', async () => {
	await reset();
	await resources.dataSource.query('CREATE FUNCTION change_flash_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.title = \'refetch\' THEN NEW.title = \'stored\'; NEW."likedCount" = 7; NEW.visibility = \'private\'; ELSIF NEW.title = \'hideafter\' THEN DELETE FROM flash WHERE id = NEW.id; END IF; RETURN NEW; END $$');
	await resources.dataSource.query('CREATE TRIGGER change_flash_insert BEFORE INSERT ON flash FOR EACH ROW EXECUTE FUNCTION change_flash_insert()');
	try {
		const response = await request('create', { title: 'refetch', summary: '', script: '', permissions: [] });
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ title: 'stored', likedCount: 7, visibility: 'private' });
	} finally {
		await resources.dataSource.query('DROP TRIGGER change_flash_insert ON flash');
		await resources.dataSource.query('DROP FUNCTION change_flash_insert()');
	}
	await resources.dataSource.query('CREATE FUNCTION hide_flash_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN UPDATE flash SET id = id || \'hidden\' WHERE id = NEW.id; RETURN NEW; END $$');
	await resources.dataSource.query('CREATE TRIGGER hide_flash_insert AFTER INSERT ON flash FOR EACH ROW EXECUTE FUNCTION hide_flash_insert()');
	try {
		expect((await request('create', { title: 'retained after refetch failure', summary: '', script: '', permissions: [] })).status).toBe(500);
		expect(await resources.dataSource.getRepository(MiFlash).countBy({ title: 'retained after refetch failure' })).toBe(1);
	} finally {
		await resources.dataSource.query('DROP TRIGGER hide_flash_insert ON flash');
		await resources.dataSource.query('DROP FUNCTION hide_flash_insert()');
	}
});

test('create and update timestamp after blocked authorization and lookup, and audit timestamps after deletion', async () => {
	await reset();
	for (const [operation, table] of [['create', 'meta'], ['update', 'flash']] as const) {
		const runner = resources.dataSource.createQueryRunner();
		await runner.connect();
		await runner.startTransaction();
		await runner.query(`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`);
		let response: Promise<Response> | undefined;
		let releasedAt = 0;
		try {
			response = request(operation, operation === 'create' ? { title: 'late create', summary: '', script: '', permissions: [] } : { flashId: 'flash', title: 'late update' });
			const deadline = Date.now() + 3000;
			for (;;) {
				const waiting = await resources.dataSource.query('SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = \'Lock\' AND query ILIKE $1', [`%${table}%`]);
				if (waiting.length) {
					break;
				}
				if (Date.now() > deadline) {
					throw Error('request did not reach the blocked source boundary');
				}
				await new Promise(resolve => setTimeout(resolve, 10));
			}
			await new Promise(resolve => setTimeout(resolve, 100));
			releasedAt = Date.now();
			await runner.commitTransaction();
		} finally {
			if (runner.isTransactionActive) {
				await runner.rollbackTransaction();
			}
			await runner.release();
		}
		const result = await response!;
		expect(result.status).toBe(operation === 'create' ? 200 : 204);
		const saved = await resources.dataSource.getRepository(MiFlash).findOneByOrFail({ title: operation === 'create' ? 'late create' : 'late update' });
		expect(saved.updatedAt.getTime()).toBeGreaterThanOrEqual(releasedAt);
	}
	await resources.dataSource.query('CREATE FUNCTION delay_flash_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(0.12); RETURN OLD; END $$');
	await resources.dataSource.query('CREATE TRIGGER delay_flash_delete AFTER DELETE ON flash FOR EACH ROW EXECUTE FUNCTION delay_flash_delete()');
	try {
		const began = Date.now();
		expect((await request('delete', { flashId: 'flash' }, tokens.moderator)).status).toBe(204);
		await drainHttpAppWork(app);
		const audit = await resources.dataSource.getRepository(MiModerationLog).findOneByOrFail({ type: 'deleteFlash' });
		expect(createIdCodec('aidx').createdAtFromId(audit.id)).toBeGreaterThanOrEqual(began + 100);
	} finally {
		await resources.dataSource.query('DROP TRIGGER delay_flash_delete ON flash');
		await resources.dataSource.query('DROP FUNCTION delay_flash_delete()');
	}
});
