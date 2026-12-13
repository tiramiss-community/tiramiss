/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { MiAccessToken, MiDriveFile, MiGalleryPost, MiGalleryLike, MiModerationLog, MiRole, MiRoleAssignment, MiUser } from 'backend-upstream/entities';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { assertMigrationsApplied } from '../../src/platform/database/check-migrations.js';
import { assertSchemaMatches } from '../../src/platform/database/check-schema.js';
import { createTestLogger } from '../helpers/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { packPinnedGalleryFiles } from '../helpers/pinned-gallery-drive.js';
import { createTestDatabase } from '../helpers/database.js';
import type { Server } from 'node:http';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Server;
let url: string;
const tokens = { alice: 'alicetoken123456', bob: 'bobtoken12345678', moderator: 'moderatortoken12' };
const posts = () => resources.dataSource.getRepository(MiGalleryPost);
const auditFailures: unknown[] = [];
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createTestLogger('gallery', line => {
		const entry = JSON.parse(line);
		if (entry.event === 'gallery.audit-failed') {
			auditFailures.push(entry);
		}
	}));
	await resources.dataSource.getRepository(MiUser).insert(Object.entries(tokens).map(([id, token]) => {
		const username = id === 'alice' ? 'gallery_author' : id;
		return { id, username, usernameLower: username, token };
	}));
	await resources.dataSource.getRepository(MiRole).insert({ id: 'modrole', name: 'moderator', description: '', updatedAt: new Date(), lastUsedAt: new Date(), isModerator: true });
	await resources.dataSource.getRepository(MiRoleAssignment).insert({ id: 'modassign', userId: 'moderator', roleId: 'modrole' });
	await resources.dataSource.getRepository(MiAccessToken).insert([
		{ id: 'writegallery', userId: 'alice', token: 'gallerywritetoken', hash: 'gallerywritetoken', permission: ['write:gallery'] },
		{ id: 'readgallery', userId: 'alice', token: 'galleryread', hash: 'galleryread', permission: ['read:gallery'] },
	]);
	await resources.dataSource.getRepository(MiDriveFile).insert(['file', 'file2', 'foreign'].map(id => ({ id, userId: id === 'foreign' ? 'bob' : 'alice', storedInternal: true, name: `${id}.png`, type: 'image/png', md5: '0'.repeat(32), size: 1, url: `https://storage/${id}`, webpublicUrl: `https://storage/public-${id}`, properties: { width: 10, height: 20, orientation: 6 }, requestIp: '192.0.2.1' })));
	app = createBackendHttpApp(resources, database.config);
	server = await listenHttp(app, { port: 0 });
	url = `http://127.0.0.1:${(server.address() as {
		port: number;
	}).port}`;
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

function call(operation: string, input: object, token: string | null = tokens.alice, method = 'POST') {
	return fetch(`${url}/api/gallery/posts/${operation}`, { method, headers: { 'Content-Type': 'application/json' }, ...(method === 'POST' ? { body: JSON.stringify({ i: token, ...input }) } : {}) });
}

async function reset() {
	await drainHttpAppWork(app);
	await posts().createQueryBuilder().delete().execute();
	await resources.dataSource.getRepository(MiModerationLog).createQueryBuilder().delete().execute();
	await posts().insert({ id: 'post', userId: 'alice', updatedAt: new Date(0), title: 'original', description: 'old', fileIds: ['file', 'missing', 'file2'], isSensitive: true, tags: ['tag'], likedCount: 1 });
}

test('schema and migrations include synchronized gallery definitions', async () => {
	await assertMigrationsApplied(database.config.database);
	await assertSchemaMatches(database.config.database);
});
test('create filters foreign/missing attachments in input order and renders saved public Drive data', async () => {
	await reset();
	const response = await call('create', { title: 'new', fileIds: ['file2', 'foreign', 'missing', 'file'] }, 'gallerywritetoken');
	expect(response.status, await response.clone().text()).toBe(200);
	const view = await response.json();
	expect(view).toMatchObject({ title: 'new', description: null, fileIds: ['file2', 'file'], isSensitive: false, isLiked: false, likedCount: 0, user: { id: 'alice' } });
	expect(view).not.toHaveProperty('tags');
	expect(view.files.map((file: any) => file.id)).toEqual(['file2', 'file']);
	expect(view.files[0]).toMatchObject({ url: 'https://storage/public-file2', userId: 'alice', folder: null, user: null, properties: { width: 20, height: 10 } });
	expect(view.files[0]).not.toHaveProperty('requestIp');
	expect(await posts().findOneByOrFail({ id: view.id })).toMatchObject({ fileIds: ['file2', 'file'], title: 'new' });
});
test('show preserves fileIds but drops missing files and uses viewer isLiked', async () => {
	await reset();
	await resources.dataSource.getRepository(MiGalleryLike).insert({ id: 'like', postId: 'post', userId: 'bob' });
	const guest = await (await call('show', { postId: 'post' }, null)).json();
	expect(guest).not.toHaveProperty('isLiked');
	expect(guest.tags).toEqual(['tag']);
	expect(guest.fileIds).toEqual(['file', 'missing', 'file2']);
	expect(guest.files.map((file: any) => file.id)).toEqual(['file', 'file2']);
	expect(await (await call('show', { postId: 'post' }, tokens.bob)).json()).toMatchObject({ isLiked: true });
});
test('update preserves omitted fields, defaults sensitivity, returns unchanged foreign post and fails missing lookup', async () => {
	await reset();
	const foreign = await call('update', { postId: 'post', title: 'foreign' }, tokens.bob);
	expect(foreign.status).toBe(200);
	expect(await foreign.json()).toMatchObject({ title: 'original', isSensitive: true });
	expect((await posts().findOneByOrFail({ id: 'post' })).updatedAt).toEqual(new Date(0));
	const own = await call('update', { postId: 'post', description: null });
	expect(own.status).toBe(200);
	expect(await own.json()).toMatchObject({ title: 'original', description: null, isSensitive: false, fileIds: ['file', 'missing', 'file2'] });
	expect((await call('update', { postId: 'missing' })).status).toBe(500);
});
test('invalid input and no owned attachments leave persistence unchanged', async () => {
	await reset();
	const before = await posts().find();
	for (const input of [{ title: '', fileIds: ['file'] }, { title: 'bad', fileIds: [] }, { title: 'bad', fileIds: ['file', 'file'] }, { title: 'bad', fileIds: ['bad-id'] }, { title: 'bad', fileIds: Array.from({ length: 33 }, (_, i) => `file${i}`) }]) {
		expect((await call('create', input)).status).toBe(400);
	}
	for (const operation of ['create', 'update']) {
		expect((await call(operation, { title: 'bad', postId: 'post', fileIds: ['foreign', 'missing'] })).status).toBe(500);
	}
	expect(await posts().find()).toEqual(before);
});
test('credentials/scopes/suspension/moved-account gate applies before validation; delete permits moved owner', async () => {
	await reset();
	for (const operation of ['create', 'update', 'delete']) {
		const response = await call(operation, {}, null);
		expect(response.status).toBe(401);
		expect((await response.json()).error.code).toBe('CREDENTIAL_REQUIRED');
	}
	for (const [token, code, status] of [[null, 'CREDENTIAL_REQUIRED', 401], ['invalidtoken', 'AUTHENTICATION_FAILED', 401], ['galleryread', 'PERMISSION_DENIED', 403]] as const) {
		const response = await call('create', {}, token);
		expect(response.status).toBe(status);
		expect((await response.json()).error.code).toBe(code);
	}
	await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: true, movedToUri: 'https://moved.test/u' });
	try {
		expect((await (await call('create', {})).json()).error.code).toBe('YOUR_ACCOUNT_SUSPENDED');
	} finally {
		await resources.dataSource.getRepository(MiUser).update('alice', { isSuspended: false });
	}
	try {
		expect((await (await call('update', {})).json()).error.code).toBe('YOUR_ACCOUNT_MOVED');
		expect((await call('delete', { postId: 'post' })).status).toBe(204);
	} finally {
		await resources.dataSource.getRepository(MiUser).update('alice', { movedToUri: null });
	}
	expect((await call('show', {}, null, 'GET')).status).toBe(405);
});
test('delete errors and moderator audit snapshot, like cascade, owner has no audit', async () => {
	await reset();
	const likes = resources.dataSource.getRepository(MiGalleryLike);
	const audits = resources.dataSource.getRepository(MiModerationLog);
	await likes.insert({ id: 'like', postId: 'post', userId: 'bob' });
	const post = await posts().findOneByOrFail({ id: 'post' });
	for (const [input, token, code, id] of [[{ postId: 'missing' }, tokens.alice, 'NO_SUCH_POST', 'ae52f367-4bd7-4ecd-afc6-5672fff427f5'], [{ postId: 'post' }, tokens.bob, 'ACCESS_DENIED', 'c86e09de-1c48-43ac-a435-1c7e42ed4496']] as const) {
		const response = await call('delete', input, token);
		expect(response.status).toBe(400);
		expect((await response.json()).error).toMatchObject({ code, id });
		await drainHttpAppWork(app);
		expect(await posts().find()).toEqual([post]);
		expect(await likes.countBy({ postId: 'post' })).toBe(1);
		expect(await audits.count()).toBe(0);
	}
	expect((await call('delete', { postId: 'post' }, tokens.moderator)).status).toBe(204);
	await drainHttpAppWork(app);
	expect(await posts().count()).toBe(0);
	expect(await likes.count()).toBe(0);
	expect((await audits.find()).map(({ userId, type, info }) => ({ userId, type, info }))).toStrictEqual([{
		userId: 'moderator', type: 'deleteGalleryPost',
		info: { postId: 'post', postUserId: 'alice', postUserUsername: 'gallery_author', post: JSON.parse(JSON.stringify(post)) },
	}]);
	for (const owner of ['alice', 'moderator'] as const) {
		await reset();
		await posts().update('post', { userId: owner });
		expect((await call('delete', { postId: 'post' }, tokens[owner])).status).toBe(204);
		await drainHttpAppWork(app);
		expect(await posts().count()).toBe(0);
		expect(await audits.count()).toBe(0);
	}
});
test('database save failures preserve prior state; failed saved-row refetch retains insertion', async () => {
	await reset();
	const before = await posts().find();
	for (const operation of ['create', 'update']) {
		expect((await call(operation, { postId: 'post', title: 'x'.repeat(257), fileIds: ['file'] })).status).toBe(500);
		expect(await posts().find()).toEqual(before);
	}
	await resources.dataSource.query('CREATE FUNCTION fail_gallery_refetch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.id = NEW.id || \'hidden\'; RETURN NEW; END $$');
	await resources.dataSource.query('CREATE TRIGGER fail_gallery_refetch BEFORE INSERT ON gallery_post FOR EACH ROW EXECUTE FUNCTION fail_gallery_refetch()');
	try {
		expect((await call('create', { title: 'retained', fileIds: ['file'] })).status).toBe(500);
		expect(await posts().countBy({ title: 'retained' })).toBe(1);
	} finally {
		await resources.dataSource.query('DROP TRIGGER fail_gallery_refetch ON gallery_post');
		await resources.dataSource.query('DROP FUNCTION fail_gallery_refetch()');
	}
});
test('production Redis gives create20/update300 separate user and guest quotas', async () => {
	await reset();
	const previous = process.env.NODE_ENV;
	const originalUrl = url;
	process.env.NODE_ENV = 'production';
	const limited = createBackendHttpApp(resources, database.config);
	const listener = await listenHttp(limited, { port: 0 });
	url = `http://127.0.0.1:${(listener.address() as {
		port: number;
	}).port}`;
	try {
		for (const [operation, maximum] of [['create', 20], ['update', 300]] as const) {
			for (let i = 0; i < maximum; i++) {
				expect((await call(operation, {}, tokens.bob)).status).toBe(400);
			}
			const exceeded = await call(operation, {}, tokens.bob);
			expect(exceeded.status).toBe(429);
			expect((await exceeded.json()).error.code).toBe('RATE_LIMIT_EXCEEDED');
			expect(exceeded.headers.get('Retry-After')).not.toBeNull();
		}
		for (let i = 0; i < 20; i++) {
			expect((await call('create', {}, null)).status).toBe(401);
		}
		expect((await call('create', {}, null)).status).toBe(429);
		expect((await call('create', {}, tokens.alice)).status).toBe(400);
	} finally {
		await closeHttp(listener);
		await drainHttpAppWork(limited);
		url = originalUrl;
		if (previous === undefined) {
			delete process.env.NODE_ENV;
		} else {
			process.env.NODE_ENV = previous;
		}
	}
});
test('delete failure retains post/likes; audit failure retains committed deletion', async () => {
	await reset();
	await resources.dataSource.getRepository(MiGalleryLike).insert({ id: 'like', postId: 'post', userId: 'bob' });
	await resources.dataSource.query('CREATE FUNCTION reject_gallery_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION \'delete unavailable\'; END $$');
	await resources.dataSource.query('CREATE TRIGGER reject_gallery_delete BEFORE DELETE ON gallery_post FOR EACH ROW EXECUTE FUNCTION reject_gallery_delete()');
	try {
		expect((await call('delete', { postId: 'post' }, tokens.moderator)).status).toBe(500);
		expect(await posts().count()).toBe(1);
		expect(await resources.dataSource.getRepository(MiGalleryLike).count()).toBe(1);
		await drainHttpAppWork(app);
		expect(await resources.dataSource.getRepository(MiModerationLog).count()).toBe(0);
	} finally {
		await resources.dataSource.query('DROP TRIGGER reject_gallery_delete ON gallery_post');
		await resources.dataSource.query('DROP FUNCTION reject_gallery_delete()');
	}
	await resources.dataSource.query('CREATE FUNCTION reject_gallery_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION \'audit unavailable\'; END $$');
	await resources.dataSource.query('CREATE TRIGGER reject_gallery_audit BEFORE INSERT ON moderation_log FOR EACH ROW EXECUTE FUNCTION reject_gallery_audit()');
	const failureCount = auditFailures.length;
	try {
		expect((await call('delete', { postId: 'post' }, tokens.moderator)).status).toBe(204);
		await drainHttpAppWork(app);
		expect(await posts().count()).toBe(0);
		expect(await resources.dataSource.getRepository(MiGalleryLike).count()).toBe(0);
		expect(await resources.dataSource.getRepository(MiModerationLog).count()).toBe(0);
		expect(auditFailures.slice(failureCount)).toMatchObject([{
			event: 'gallery.audit-failed', level: 'error', error: { code: 'P0001' },
		}]);
	} finally {
		await resources.dataSource.query('DROP TRIGGER reject_gallery_audit ON moderation_log');
		await resources.dataSource.query('DROP FUNCTION reject_gallery_audit()');
	}
});
test('a failed owner lookup leaves the Gallery deletion committed without an audit', async () => {
	await reset();
	await resources.dataSource.getRepository(MiUser).insert({ id: 'galleryowner', username: 'galleryowner', usernameLower: 'galleryowner' });
	await posts().update('post', { userId: 'galleryowner' });
	await resources.dataSource.getRepository(MiGalleryLike).insert({ id: 'like', postId: 'post', userId: 'bob' });
	await resources.dataSource.query(`
		CREATE FUNCTION remove_gallery_owner() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN
			IF OLD."userId" = 'galleryowner' THEN
				DELETE FROM "user" WHERE id = OLD."userId";
			END IF;
			RETURN OLD;
		END $$;
		CREATE TRIGGER remove_gallery_owner AFTER DELETE ON gallery_post
		FOR EACH ROW EXECUTE FUNCTION remove_gallery_owner();
	`);
	try {
		const response = await call('delete', { postId: 'post' }, tokens.moderator);
		expect(response.status).toBe(500);
		expect(await response.json()).toHaveProperty('error.code', 'INTERNAL_ERROR');
		await drainHttpAppWork(app);
		expect(await posts().count()).toBe(0);
		expect(await resources.dataSource.getRepository(MiGalleryLike).count()).toBe(0);
		expect(await resources.dataSource.getRepository(MiModerationLog).count()).toBe(0);
	} finally {
		await resources.dataSource.query('DROP TRIGGER remove_gallery_owner ON gallery_post');
		await resources.dataSource.query('DROP FUNCTION remove_gallery_owner()');
	}
});
test('create/update/show Drive files match actual fixed packManyByIds through packNullable', async () => {
	await reset();
	const stored = await resources.dataSource.getRepository(MiDriveFile).findBy([{ id: 'file' }, { id: 'file2' }]);
	const createdAt = (id: string) => Number.parseInt(id.slice(0, 8), 36) + Date.UTC(2000, 0, 1);
	for (const operation of ['show', 'update', 'create']) {
		const input = operation === 'create' ? { title: 'source files', fileIds: ['file2', 'file'] } : { postId: 'post' };
		const response = await call(operation, input);
		expect(response.status).toBe(200);
		const view = await response.json();
		const expected = await packPinnedGalleryFiles(view.fileIds, stored, createdAt);
		expect(view.files).toEqual(JSON.parse(JSON.stringify(expected)));
		expect(view.files.every((file: any) => file.userId === 'alice' && file.user === null)).toBe(true);
	}
});
test('like material lookup failure after create/update leaves the saved change in place', async () => {
	await reset();
	for (const operation of ['create', 'update'] as const) {
		const failure = vi.spyOn(resources.dataSource.getRepository(MiGalleryLike), 'existsBy').mockRejectedValueOnce(new Error('like material unavailable'));
		try {
			const response = await call(operation, { postId: 'post', title: `saved-${operation}`, fileIds: ['file'] });
			expect(response.status).toBe(500);
			expect(failure).toHaveBeenCalledOnce();
			expect(await posts().countBy({ title: `saved-${operation}` })).toBe(1);
		} finally {
			failure.mockRestore();
		}
	}
});
