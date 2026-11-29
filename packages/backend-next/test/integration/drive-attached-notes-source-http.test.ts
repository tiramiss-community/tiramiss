/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { MiDriveFile, MiEmoji, MiFollowing, MiMeta, MiNote, MiPoll, MiPollVote, MiRole, MiRoleAssignment, MiUser } from 'backend-upstream/entities';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { listenHttp, closeHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import type { Server } from 'node:http';
const directory = new URL('../../../../docs/superpowers/compatibility/drive-attached-notes/', import.meta.url);
const corpus = JSON.parse(readFileSync(new URL('corpus.json', directory), 'utf8')) as {
	users: string[]; files: Pick<MiDriveFile, 'id' | 'userId'>[]; notes: MiNote[]; polls: MiPoll[];
	votes: Pick<MiPollVote, 'userId' | 'noteId' | 'choice'>[]; followings: Pick<MiFollowing, 'followerId' | 'followeeId'>[];
	cases: { id: string; input: object; actor: string }[];
};
const observations = JSON.parse(readFileSync(new URL('observations.json', directory), 'utf8')) as { cases: { id: string; result?: unknown; error?: { code: string; id?: string } }[] };
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Server;
let origin: string;
const token = (actor: string) => `native${actor.padStart(10, '0')}`;
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('attached-source-http', () => {}));
	await resources.dataSource.getRepository(MiMeta).insert({ id: 'singleton', ugcVisibilityForVisitor: 'all', enableReactionsBuffering: false });
	await resources.dataSource.getRepository(MiUser).insert(corpus.users.map(username => ({ id: username, username, usernameLower: username, token: token(username), host: username === 'remote' ? 'remote.test' : null, emojis: username === 'remote' ? ['smile'] : [], makeNotesHiddenBefore: username === 'hidden' ? -1 : null, makeNotesFollowersOnlyBefore: username === 'followers' ? -1 : null })));
	await resources.dataSource.getRepository(MiEmoji).insert({ id: 'emoji', name: 'smile', host: 'remote.test', originalUrl: 'https://remote.test/smile.png', publicUrl: 'https://remote.test/smile.png', type: 'image/png' });
	await resources.dataSource.getRepository(MiRole).insert({ id: 'role', name: 'moderator', description: '', isModerator: true, updatedAt: new Date(), lastUsedAt: new Date() });
	await resources.dataSource.getRepository(MiRoleAssignment).insert({ id: 'assignment', roleId: 'role', userId: 'mod' });
	await resources.dataSource.getRepository(MiFollowing).insert(corpus.followings.map((f, i) => ({ ...f, id: `following${i}` })));
	await resources.dataSource.getRepository(MiDriveFile).insert(corpus.files.map(file => ({ ...file, storedInternal: true, name: 'attached.png', type: 'image/png', size: 12, properties: { width: 10, height: 20, orientation: 6 }, url: `https://files/${file.id}`, webpublicUrl: `https://public/${file.id}`, md5: file.id })));
	// Insert references before referring notes so the actual FK constraints remain enabled.
	for (const note of corpus.notes) {
		await resources.dataSource.getRepository(MiNote).insert(note);
	}
	await resources.dataSource.getRepository(MiPoll).insert(corpus.polls.map(poll => ({ ...poll, userId: 'bob', noteVisibility: 'public' })));
	await resources.dataSource.getRepository(MiPollVote).insert(corpus.votes.map((vote, i) => ({ ...vote, id: `vote${i}` })));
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

function normalize(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map(normalize);
	}
	if (value && typeof value === 'object') {
		return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, key === 'user' ? { id: (v as { id: string }).id } : key === 'files' ? (v as { id: string }[]).map(f => ({ id: f.id })) : normalize(v)]));
	}
	return value;
}

for (const c of corpus.cases) {
	test(`pinned handler/packMany PostgreSQL to real HTTP/PG: ${c.id}`, async () => {
		const expected = observations.cases.find(o => o.id === c.id)!;
		const response = await fetch(`${origin}/api/drive/files/attached-notes`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token(c.actor)}` }, body: JSON.stringify(c.input) });
		const body = await response.json();
		if (expected.error) {
			expect(response.status).toBe(400);
			expect(body).toHaveProperty('error.code', expected.error.code);
			if (expected.error.id) {
				expect(body).toHaveProperty('error.id', expected.error.id);
			}
		} else {
			expect(response.status, JSON.stringify(body)).toBe(200);
			expect(normalize(body)).toEqual(normalize(expected.result));
		}
	});
}
test('the real shared packer exposes public attachment URLs/properties and complete UserLite', async () => {
	const response = await fetch(`${origin}/api/drive/files/attached-notes`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token('alice')}` }, body: JSON.stringify({ fileId: corpus.files[0].id, limit: 100 }) });
	const body = await response.json();
	expect(body.find((n: { userId: string }) => n.userId === 'remote').user.emojis).toEqual({ smile: 'https://remote.test/smile.png' });
	const visible = body.find((n: { text: string; files: unknown[] }) => n.text === 'attached' && n.files.length > 0);
	expect(visible.user).toMatchObject({ id: visible.userId, username: visible.userId, avatarDecorations: [] });
	expect(visible.files[0]).toMatchObject({ id: corpus.files[0].id, url: `https://public/${corpus.files[0].id}`, properties: { width: 20, height: 10 }, userId: 'alice' });
	expect(visible.files[0].properties).not.toHaveProperty('orientation');
});
test('queries leave note/file/poll/following persistence unchanged', async () => {
	expect(await resources.dataSource.getRepository(MiNote).find({ order: { id: 'ASC' } })).toMatchObject(corpus.notes);
	expect(await resources.dataSource.getRepository(MiDriveFile).count()).toBe(corpus.files.length);
	expect(await resources.dataSource.getRepository(MiPollVote).count()).toBe(corpus.votes.length);
	expect(await resources.dataSource.getRepository(MiFollowing).count()).toBe(corpus.followings.length);
});
