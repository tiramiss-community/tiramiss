/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiDriveFile, MiMeta, MiNote, MiUser, MiUserProfile } from 'backend-upstream/entities';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { createPinnedUserFeeds } from '../helpers/pinned-user-feeds.js';
import type { Server } from 'node:http';

const now = Date.UTC(2026, 10, 1);
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let server: Server;
let upstream: Awaited<ReturnType<typeof createPinnedUserFeeds>>;
let origin: string;
const meta = { ugcVisibilityForVisitor: 'all' as 'all' | 'local' | 'none', iconUrl: 'https://local.test/icon.png', proxyRemoteFiles: true };
const ids = createIdCodec('aidx');
const id = (offset: number) => ids.newId(now + offset);
let selected: string;
const feedConfig = { url: 'https://local.test', mediaProxy: 'https://proxy.test', externalMediaProxyEnabled: true };

async function compare(path: string, method = 'GET', accept = '*/*') {
	const read = async (base: string) => {
		const response = await fetch(`${base}${path}`, { method, headers: { Accept: accept } });
		const body = (await response.text()).replace(/(ERROR ID: )[0-9a-f]{8}-[0-9a-f-]{27}/g, '$1ERROR_ID');
		return { status: response.status, contentType: response.headers.get('content-type'), cacheControl: response.headers.get('cache-control'), body };
	};
	const expected = await read(upstream.origin);
	const actual = await read(origin);
	expect(actual).toEqual(expected);
	return actual;
}

async function settings(ugc: 'all' | 'local' | 'none') {
	meta.ugcVisibilityForVisitor = ugc;
	await resources.dataSource.getRepository(MiMeta).update('x', { ugcVisibilityForVisitor: ugc as 'all' | 'local' | 'none' });
	await resources.meta.fetch(true);
}

beforeAll(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(now);
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	database.config.url = 'https://local.test';
	database.config.noteMedia = { mediaProxy: 'https://proxy.test', externalMediaProxyEnabled: true };
	resources = await connectResources(database.config, createLogger('feeds-test', () => {}));
	await resources.meta.fetch();
	await resources.dataSource.getRepository(MiMeta).update('x', meta);
	await resources.meta.fetch(true);
	const users = [
		{ id: 'alice', username: 'Alice', name: 'Alice & <friend>', host: null },
		{ id: 'remote', username: 'Bob', host: 'remote.test' },
		{ id: 'suspended', username: 'Suspended', isSuspended: true },
		{ id: 'signin', username: 'Signin', requireSigninToViewContents: true },
		{ id: 'empty', username: 'Empty' },
		{ id: 'system', username: 'System.Bot' },
	];
	for (const user of users) {
		await resources.dataSource.getRepository(MiUser).insert({ ...user, usernameLower: user.username.toLowerCase(), notesCount: 42, followingCount: 4, followersCount: 5 });
		await resources.dataSource.getRepository(MiUserProfile).insert({ userId: user.id, description: 'Profile & description', followingVisibility: 'followers' });
	}
	await resources.dataSource.getRepository(MiDriveFile).insert([
		{ id: 'file1', md5: '0'.repeat(32), name: 'image.png', type: 'image/png', size: 1, storedInternal: false, url: 'https://images.test/original.png', webpublicUrl: 'https://images.test/public.png' },
		{ id: 'file2', md5: '1'.repeat(32), name: 'remote.png', type: 'image/png', size: 1, storedInternal: false, userHost: 'remote.test', uri: 'https://remote.test/image.png', url: 'https://images.test/remote.png' },
	]);
	const root = id(-100000);
	await resources.dataSource.getRepository(MiNote).insert({ id: root, userId: 'alice', text: 'oldest eligible', visibility: 'public' });
	for (let index = 0; index < 25; index++) {
		const noteId = id(-90000 + index * 1000);
		if (index === 24) {
			selected = noteId;
		}
		await resources.dataSource.getRepository(MiNote).insert({
			id: noteId, userId: 'alice', text: index === 23 ? null : `**bold** <>&\n#tag @Bob@remote.test :wave: ${index}`,
			cw: index === 24 ? 'Warning & <cw>' : null, visibility: index === 21 ? 'home' : 'public',
			fileIds: index === 24 ? ['file2'] : index === 23 ? ['file1'] : [],
			mentionedRemoteUsers: JSON.stringify([{ username: 'Bob', host: 'remote.test', uri: 'https://remote.test/users/bob', url: 'https://remote.test/@Bob' }]),
			replyId: index === 22 ? root : null,
		});
	}
	for (const visibility of ['followers', 'specified'] as const) {
		await resources.dataSource.getRepository(MiNote).insert({ id: id(-1000), userId: 'alice', visibility, text: 'never public' });
	}
	await resources.dataSource.getRepository(MiNote).insert({ id: id(-500), userId: 'alice', renoteId: root, text: 'quote excluded', visibility: 'public' });
	await resources.dataSource.getRepository(MiNote).insert({ id: id(-3000), userId: 'remote', userHost: 'remote.test', visibility: 'home', text: 'remote note' });
	upstream = await createPinnedUserFeeds(resources.dataSource, feedConfig, meta);
	server = await listenHttp(createBackendHttpApp(resources, database.config), { port: 0 });
	origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
	try {
		if (server) {
			await closeHttp(server);
		}
		await upstream?.app.close();
		await resources?.close();
		await database?.close();
	} finally {
		vi.useRealTimers();
	}
});

for (const format of ['atom', 'rss', 'json']) {
	for (const acct of ['Alice', 'aLiCe', '@Alice', 'Alice@', 'Bob@remote.test', 'Empty', 'System.Bot', 'missing', 'Suspended', 'Signin', 'Alice@local.test', '%41lice', 'Bob@REMOTE.test']) {
		test(`pinned PostgreSQL / listening HTTP ${acct}.${format}`, async () => {
			await settings('all');
			await compare(`/@${acct}.${format}`);
		});
	}
	test(`HEAD ${format}`, async () => {
		await settings('all'); await compare(`/@Alice.${format}`, 'HEAD'); 
	});
	test(`router bad encoding and parameter length ${format}`, async () => {
		for (const acct of ['x'.repeat(101), '%ZZ', '%E3%81']) {
			await compare(`/@${acct}.${format}`);
		}
	});
	test(`feed ${format} takes precedence over generic actor routes regardless of Accept`, async () => {
		await settings('all');
		for (const accept of ['application/activity+json', 'text/html']) {
			expect((await compare(`/@Alice.${format}`, 'GET', accept)).status).toBe(200);
		}
	});
	for (const ugc of ['none', 'local'] as const) {
		test(`visitor ${ugc} ${format}`, async () => {
			await settings(ugc);
			await compare(`/@Alice.${format}`);
			await compare(`/@Bob@remote.test.${format}`);
		});
	}
}

test('saved avatar, hidden counts, empty name, and empty CW retain upstream serialization', async () => {
	await settings('all');
	await resources.dataSource.getRepository(MiUser).update('alice', { name: '', avatarId: 'file1', avatarUrl: 'https://images.test/avatar.png' });
	await resources.dataSource.getRepository(MiUserProfile).update({ userId: 'alice' }, { followingVisibility: 'public', followersVisibility: 'private', description: '' });
	await resources.dataSource.getRepository(MiNote).update(selected, { cw: '', text: '' });
	try {
		for (const format of ['atom', 'rss', 'json']) {
			await compare(`/@Alice.${format}`);
		}
	} finally {
		await resources.dataSource.getRepository(MiUser).update('alice', { name: 'Alice & <friend>', avatarId: null, avatarUrl: null });
		await resources.dataSource.getRepository(MiUserProfile).update({ userId: 'alice' }, { followingVisibility: 'followers', followersVisibility: 'public', description: 'Profile & description' });
		await resources.dataSource.getRepository(MiNote).update(selected, { cw: 'Warning & <cw>', text: '**bold** <>&\n#tag @Bob@remote.test :wave: 24' });
	}
});

test('profile absence propagates the same ordinary failure', async () => {
	await settings('all');
	await resources.dataSource.getRepository(MiUserProfile).delete({ userId: 'empty' });
	try {
		expect((await compare('/@Empty.json')).status).toBe(500);
	} finally {
		await resources.dataSource.getRepository(MiUserProfile).insert({ userId: 'empty', description: 'Profile & description', followingVisibility: 'followers' });
	}
});

test('multiple images and absent files preserve the pinned choice with one attachment query for the page', async () => {
	await settings('all');
	await resources.dataSource.getRepository(MiNote).update(selected, { fileIds: ['file2', 'missing-file', 'file1'] });
	const expected = await (await fetch(`${upstream.origin}/@Alice.json`)).text();
	const read = vi.spyOn(resources.dataSource.getRepository(MiDriveFile), 'findBy');
	try {
		const actual = await (await fetch(`${origin}/@Alice.json`)).text();
		expect(actual).toBe(expected);
		expect(read).toHaveBeenCalledTimes(1);
	} finally {
		read.mockRestore();
		await resources.dataSource.getRepository(MiNote).update(selected, { fileIds: ['file2'] });
	}
});

test('feed route accepts one path component and preserves the ordinary unmatched route response', async () => {
	const missing = await fetch(`${origin}/a-missing-route`);
	const expected = { status: missing.status, contentType: missing.headers.get('content-type'), body: await missing.text() };
	for (const format of ['atom', 'rss', 'json']) {
		const response = await fetch(`${origin}/@Alice/extra.${format}`);
		expect({ status: response.status, contentType: response.headers.get('content-type'), body: await response.text() }).toEqual(expected);
		expect((await fetch(`${upstream.origin}/@Alice/extra.${format}`)).status).toBe(404);
	}
});

test('local file-proxy and direct image variants use the same saved Drive URL decision', async () => {
	await settings('all');
	await closeHttp(server);
	feedConfig.externalMediaProxyEnabled = false;
	database.config.noteMedia!.externalMediaProxyEnabled = false;
	await resources.dataSource.getRepository(MiDriveFile).update('file2', { isLink: true, webpublicAccessKey: 'web-key' });
	server = await listenHttp(createBackendHttpApp(resources, database.config), { port: 0 });
	origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
	try {
		for (const enabled of [true, false]) {
			meta.proxyRemoteFiles = enabled;
			await resources.dataSource.getRepository(MiMeta).update('x', { proxyRemoteFiles: enabled });
			await resources.meta.fetch(true);
			const response = await compare('/@Alice.json');
			expect(JSON.parse(response.body).items[0].image).toBe(enabled ? 'https://local.test/files/web-key' : 'https://images.test/remote.png');
		}
	} finally {
		meta.proxyRemoteFiles = true;
		await resources.dataSource.getRepository(MiMeta).update('x', { proxyRemoteFiles: true });
		await resources.meta.fetch(true);
		await closeHttp(server);
		feedConfig.externalMediaProxyEnabled = true;
		database.config.noteMedia!.externalMediaProxyEnabled = true;
		server = await listenHttp(createBackendHttpApp(resources, database.config), { port: 0 });
		origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
	}
});

test('latest 20 selection preserves home and replies while excluding renotes, quotes and private notes', async () => {
	await settings('all');
	const response = await compare('/@Alice.json');
	const feed = JSON.parse(response.body);
	expect(feed.items).toHaveLength(20);
	expect(feed.items[0]).toMatchObject({ url: `https://local.test/notes/${selected}`, summary: 'Warning & <cw>', image: 'https://proxy.test/image.webp?url=https%3A%2F%2Fremote.test%2Fimage.png' });
	expect(response.body).not.toContain('never public');
	expect(response.body).not.toContain('quote excluded');
	expect(response.body).not.toContain('oldest eligible');
});

for (const column of ['makeNotesHiddenBefore', 'makeNotesFollowersOnlyBefore'] as const) {
	for (const threshold of [0, -60, now / 1000 - 75, now / 1000 - 80]) {
		test(`${column}=${threshold} filters the fetched page without refilling`, async () => {
			await settings('all');
			await resources.dataSource.getRepository(MiUser).update('alice', { [column]: threshold });
			try {
				for (const format of ['atom', 'rss', 'json']) {
					await compare(`/@Alice.${format}`);
				}
			} finally {
				await resources.dataSource.getRepository(MiUser).update('alice', { [column]: null });
			}
		});
	}
}

for (const table of ['user', 'user_profile', 'note', 'drive_file']) {
	test(`real PostgreSQL ${table} failure is a 500 and never a successful empty feed`, async () => {
		await settings('all');
		await resources.dataSource.query(`ALTER TABLE "${table}" RENAME TO "${table}_unavailable"`);
		try {
			for (const format of ['atom', 'rss', 'json']) {
				for (const method of ['GET', 'HEAD']) {
					const result = await compare(`/@Alice.${format}`, method);
					expect(result.status).toBe(500);
					expect(result.contentType).toBe('text/html; charset=utf-8');
					expect(result.cacheControl).toBe('max-age=10, must-revalidate');
					if (method === 'GET') {
						expect(result.body).toContain('ERROR CODE: 42P01');
					} else {
						expect(result.body).toBe('');
					}
				}
			}
		} finally {
			await resources.dataSource.query(`ALTER TABLE "${table}_unavailable" RENAME TO "${table}"`);
		}
	});
}
