/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { execFile } from 'node:child_process';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { MiAccessToken, MiNote, MiNoteFavorite, MiUser, MiUserProfile } from 'backend-upstream/entities';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import type { Server } from 'node:http';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let server: Server;
let url: string;
const codec = createIdCodec('aidx');
const dates = [1600000000000, 1600000001000, 1600000002000, 1600000003000];
const ids = dates.map(date => codec.newId(date));
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('favorites-list-test', () => {}));
	await resources.dataSource.getRepository(MiUser).insert(['viewer', 'other', 'author'].map(id => ({ id, username: id, usernameLower: id, token: `${id}token12345`.padEnd(16, '6') })));
	await resources.dataSource.getRepository(MiUserProfile).insert(['viewer', 'other', 'author'].map(userId => ({ userId })));
	await resources.dataSource.getRepository(MiAccessToken).insert([
		{ id: 'allowed', userId: 'viewer', token: 'readfavoritestoken', hash: 'readfavoritestoken', permission: ['read:favorites'] },
		{ id: 'denied', userId: 'viewer', token: 'readaccounttoken123', hash: 'readaccounttoken123', permission: ['read:account'] },
	]);
	await resources.dataSource.getRepository(MiNote).insert(ids.map((id, index) => ({ id: `note${index}`, userId: 'author', text: `body${index}`, visibility: index <= 1 ? 'specified' as const : 'public' as const, visibleUserIds: index === 0 ? ['viewer'] : [] })));
	await resources.dataSource.getRepository(MiNoteFavorite).insert(ids.map((id, index) => ({ id, userId: 'viewer', noteId: `note${index}` })));
	await resources.dataSource.getRepository(MiNoteFavorite).insert({ id: codec.newId(dates[3] + 1000), userId: 'other', noteId: 'note0' });
	server = await listenHttp(createBackendHttpApp(resources, database.config), { port: 0 });
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
	if (server) {
		await closeHttp(server);
	}
	await resources?.close();
	await database?.close();
});

async function request(input: object = {}, token: string | null = 'viewertoken12345') {
	return fetch(`${url}/api/i/favorites`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ i: token, ...input }) });
}

test('normal registered endpoint returns own favorites by favorite ID with viewer-aware Note rendering', async () => {
	const response = await request();
	expect(response.status).toBe(200);
	const rows = await response.json();
	expect(rows.map((row: { id: string }) => row.id)).toEqual([...ids].reverse());
	expect(rows.map((row: { createdAt: string }) => row.createdAt)).toEqual([...dates].reverse().map(date => new Date(date).toISOString()));
	expect(rows[0].note).toMatchObject({ id: 'note3', text: 'body3', userId: 'author' });
	expect(rows[3].note).toMatchObject({ id: 'note0', text: 'body0' });
	expect(rows[3].note).not.toHaveProperty('isHidden');
	expect(rows[2].note).toMatchObject({ id: 'note1', text: null, isHidden: true });
});
test('exclusive cursor IDs, dates, precedence and limit preserve upstream selection order', async () => {
	for (const [input, expected] of [
		[{ limit: 2 }, [ids[3], ids[2]]],
		[{ sinceId: ids[0] }, ids.slice(1)],
		[{ untilId: ids[3] }, ids.slice(0, 3).reverse()],
		[{ sinceId: ids[0], untilId: ids[3] }, [ids[2], ids[1]]],
		[{ sinceDate: dates[1] - 1 }, ids.slice(1)],
		[{ untilDate: dates[2] - 1 }, [ids[1], ids[0]]],
		[{ sinceId: ids[0], untilDate: dates[1] }, ids.slice(1)],
		[{ sinceDate: 0, untilDate: 0 }, [...ids].reverse()],
	] as const) {
		const response = await request(input);
		expect(response.status).toBe(200);
		expect((await response.json()).map((row: { id: string }) => row.id)).toEqual(expected);
	}
});
test('pinned endpoint and favorite pack use the same real PG owner/page/wrapper results', async () => {
	const cases = [{ userId: 'viewer', input: {} }, { userId: 'other', input: {} }, { userId: 'author', input: {} }, ...[{ limit: 2 }, { sinceId: ids[0] }, { untilId: ids[3] }, { sinceId: ids[0], untilId: ids[3] }, { sinceDate: dates[1] - 1 }, { untilDate: dates[2] - 1 }, { sinceId: ids[0], untilDate: dates[1] }, { sinceDate: 0 }].map(input => ({ userId: 'viewer', input }))];
	const dateIds = Object.fromEntries([dates[1] - 1, dates[2] - 1].map(date => [date, codec.newId(date)]));
	const child = execFile(process.execPath, [new URL('../../../../docs/superpowers/compatibility/favorites-list/source-probe.mjs', import.meta.url).pathname, '--pg'], { maxBuffer: 1024 * 1024 });
	child.stdin!.end(JSON.stringify({ database: database.config.database, cases, dateIds, createdAt: Object.fromEntries((await resources.dataSource.getRepository(MiNoteFavorite).find()).map(row => [row.id, codec.createdAtFromId(row.id)])) }));
	const output = await new Promise<string>((resolve, reject) => {
		let stdout = '';
		let stderr = '';
		child.stdout!.on('data', chunk => {
			stdout += chunk; 
		});
		child.stderr!.on('data', chunk => {
			stderr += chunk; 
		});
		child.on('error', reject);
		child.on('close', code => code === 0 ? resolve(stdout) : reject(new Error(stderr)));
	});
	const expected = JSON.parse(output);
	for (const [index, item] of cases.entries()) {
		const actual = await (await request(item.input, `${item.userId}token12345`.padEnd(16, '6'))).json();
		expect(actual.map((row: { id: string; createdAt: string; noteId: string; note: { id: string } }) => ({ id: row.id, createdAt: row.createdAt, noteId: row.noteId, note: { id: row.note.id } }))).toEqual(expected[index].map((row: { note: { id: string } }) => ({ ...row, note: { id: row.note.id } })));
	}
});

test('authentication, scope, suspension and input validation precede reading; moved accounts may read', async () => {
	for (const [token, code] of [[null, 'CREDENTIAL_REQUIRED'], ['invalidtoken12345', 'AUTHENTICATION_FAILED'], ['readaccounttoken123', 'PERMISSION_DENIED']] as const) {
		expect((await (await request({}, token)).json()).error.code).toBe(code);
	}
	for (const input of [{ limit: 0 }, { limit: 101 }, { limit: 1.5 }, { sinceId: 'bad-id' }, { untilDate: 0.5 }]) {
		expect((await (await request(input)).json()).error.code).toBe('INVALID_PARAM');
	}
	expect((await request({}, 'readfavoritestoken')).status).toBe(200);
	await resources.dataSource.getRepository(MiUser).update('viewer', { isSuspended: true });
	try {
		expect((await (await request({ limit: 0 }, 'readaccounttoken123')).json()).error.code).toBe('YOUR_ACCOUNT_SUSPENDED');
	} finally {
		await resources.dataSource.getRepository(MiUser).update('viewer', { isSuspended: false, movedToUri: 'https://remote.test/moved' });
	}
	expect((await request()).status).toBe(200);
});
test('empty owner and deleted Note return no dangling rows; storage failure is not an empty success', async () => {
	expect(await (await request({}, 'authortoken12345')).json()).toEqual([]);
	await resources.dataSource.getRepository(MiNote).delete('note3');
	expect((await (await request()).json()).map((row: { id: string }) => row.id)).toEqual(ids.slice(0, 3).reverse());
	await resources.dataSource.query('ALTER TABLE note_favorite RENAME TO note_favorite_unavailable');
	try {
		expect((await request()).status).toBe(500);
	} finally {
		await resources.dataSource.query('ALTER TABLE note_favorite_unavailable RENAME TO note_favorite');
	}
});

test('100 favorites each with a distinct reply and renote do not share the per-Note graph budget', async () => {
	const noteRows = Array.from({ length: 100 }, (_, index) => [
		{ id: `reply${index}`, userId: 'author', text: 'reply', visibility: 'public' as const },
		{ id: `renote${index}`, userId: 'author', text: 'renote', visibility: 'public' as const },
	]);
	await resources.dataSource.getRepository(MiNote).insert(noteRows.flat());
	await resources.dataSource.getRepository(MiNote).insert(noteRows.map((rows, index) => ({ id: `root${index}`, userId: 'author', text: 'root', visibility: 'public' as const, replyId: rows[0].id, renoteId: rows[1].id, replyUserId: 'author', renoteUserId: 'author' })));
	const favorites = noteRows.map((_, index) => ({ id: codec.newId(dates[3] + 10000 + index), userId: 'author', noteId: `root${index}` }));
	await resources.dataSource.getRepository(MiNoteFavorite).insert(favorites);
	const response = await request({ limit: 100 }, 'authortoken12345');
	expect(response.status).toBe(200);
	const rows = await response.json();
	expect(rows.map((row: { id: string }) => row.id)).toEqual(favorites.map(row => row.id).reverse());
	expect(rows[0].note).toMatchObject({ id: 'root99', reply: { id: 'reply99' }, renote: { id: 'renote99' } });
});
