/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { writeFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { MiAccessToken, MiBlocking, MiChannel, MiFollowing, MiMeta, MiMuting, MiNote, MiPoll, MiRole, MiRoleAssignment, MiUser, MiUserProfile } from 'backend-upstream/entities';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createDataSource } from '../../src/platform/database/data-source.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { createTestLogger } from '../helpers/logger.js';
import { loadNoteSearchSource } from '../helpers/note-search-source.js';
import type { Server } from 'node:http';
import type { EntityManager } from 'typeorm';

const codec = createIdCodec('aidx');
const at = Date.UTC(2026, 0, 12);
const pgroonga = process.env.BACKEND_NEXT_NOTE_SEARCH_PGROONGA === '1';
const observationsPath = process.env.BACKEND_NEXT_NOTE_SEARCH_OBSERVATIONS;
const observations: object[] = [];
const verifySource = process.env.BACKEND_NEXT_NOTE_SEARCH_SOURCE === '1';
const usernames = ['author', 'other', 'viewer', 'remote', 'hostBlocked', 'suspended', 'blocker', 'muted', 'mutedRemote', 'denied', 'admin', 'root', 'follower'];
type Username = typeof usernames[number];
const users = new Map(usernames.map(name => [name, codec.newId(at)]));
const userId = (name: Username) => users.get(name)!;
const token = (name: Username) => `ns${name}`.padEnd(16, '0');
const noteRecords = new Map<string, { id: string; time: number }>();
const noteId = (name: string) => noteRecords.get(name)!.id;
const noteDate = (name: string) => noteRecords.get(name)!.time;
const channelId = codec.newId(at);
const accessToken = 'note-search-test-empty-scope';
const metaId = 'singleton';

let db: Awaited<ReturnType<typeof createTestDatabase>>;
let sourceDb: Awaited<ReturnType<typeof createTestDatabase>> | undefined;
let sourceData: ReturnType<typeof createDataSource> | undefined;
let resources: Awaited<ReturnType<typeof connectResources>>;
const servers = new Map<string | undefined, Server>();
let sourceFactory: ReturnType<typeof loadNoteSearchSource> | undefined;
let initialNotes: MiNote[] = [];
const noteNames = new Map<string, string>();

async function seed(manager: EntityManager, enablePgroonga: boolean) {
	const hosts: Record<string, string> = { remote: 'remote.test', hostBlocked: 'sub.blocked.test', mutedRemote: 'muted.test' };
	await manager.getRepository(MiUser).insert(usernames.map(username => ({
		id: userId(username),
		username,
		usernameLower: username.toLowerCase(),
		host: hosts[username] ?? null,
		isSuspended: username === 'suspended',
		token: hosts[username] ? null : token(username),
	})));
	await manager.getRepository(MiUserProfile).insert(usernames.map(username => ({
		userId: userId(username),
		mutedInstances: username === 'viewer' ? ['muted.test'] : [],
	})));
	await manager.getRepository(MiMeta).insert({
		id: metaId, policies: () => '\'{"canSearchNotes":true}\'::jsonb', rootUserId: userId('root'),
		ugcVisibilityForVisitor: 'all', blockedHosts: ['blocked.test'],
	});
	const deny = { description: '', updatedAt: new Date(at), lastUsedAt: new Date(at), policies: () => '\'{"canSearchNotes":{"useDefault":false,"priority":2,"value":false}}\'::jsonb' };
	await manager.getRepository(MiRole).insert([
		{ ...deny, id: 'deny', name: 'deny' },
		{ ...deny, id: 'admd', name: 'admin deny', isAdministrator: true },
	]);
	await manager.getRepository(MiRoleAssignment).insert([
		{ id: 'deniedrole', roleId: 'deny', userId: userId('denied') },
		{ id: 'deniedroot', roleId: 'deny', userId: userId('root') },
		{ id: 'deniedadmin', roleId: 'admd', userId: userId('admin') },
	]);
	await manager.getRepository(MiBlocking).insert([
		{ id: 'blocking01', blockerId: userId('blocker'), blockeeId: userId('viewer') },
		{ id: 'blocking02', blockerId: userId('viewer'), blockeeId: userId('other') },
	]);
	await manager.getRepository(MiMuting).insert({ id: 'muting01', muterId: userId('viewer'), muteeId: userId('muted') });
	await manager.getRepository(MiFollowing).insert({ id: 'following01', followerId: userId('follower'), followeeId: userId('author') });
	await manager.getRepository(MiAccessToken).insert({
		id: 'unscoped', userId: userId('viewer'), token: accessToken, hash: 'note-search-test-unscoped-hash', permission: [],
	});
	await manager.getRepository(MiChannel).insert({ id: channelId, userId: userId('author'), name: 'Search fixture channel' });

	async function note(name: string, author: Username, fields: Partial<MiNote>) {
		if (!noteRecords.has(name)) {
			const time = at + (noteRecords.size + 1) * 60_000;
			const id = codec.newId(time);
			noteRecords.set(name, { id, time });
			noteNames.set(id, name);
		}
		const notes = manager.getRepository(MiNote);
		const reply = fields.replyId ? await notes.findOneByOrFail({ id: fields.replyId }) : null;
		const renote = fields.renoteId ? await notes.findOneByOrFail({ id: fields.renoteId }) : null;
		await notes.insert({
			id: noteId(name), userId: userId(author), userHost: hosts[author] ?? null, visibility: 'public', tags: [],
			replyUserId: reply?.userId, replyUserHost: reply?.userHost,
			renoteUserId: renote?.userId, renoteUserHost: renote?.userHost, renoteChannelId: renote?.channelId,
			...fields,
		});
	}

	await note('both', 'author', { text: 'MiXed COMMON tea coffee', tags: ['common', 'alpha', 'beta'] });
	await note('alpha', 'author', { text: 'mixed common tea', tags: ['common', 'alpha'] });
	await note('beta', 'other', { text: 'mixed common coffee', tags: ['common', 'beta'] });
	await note('gamma', 'author', { text: 'MIXED common tea', tags: ['common', 'gamma'], channelId });
	await note('literal', 'author', { text: 'Escape %_\\ string', tags: ['literal'] });
	await note('distractor', 'author', { text: 'escape abcd string' });
	await note('cwOnly', 'author', { text: null, cw: 'cwneedle' });
	await note('home', 'author', { text: 'visibility', visibility: 'home', tags: ['visibility'] });
	await note('remote', 'remote', { text: 'visibility', tags: ['visibility'] });
	await note('follower', 'author', { text: 'visibility', visibility: 'followers', tags: ['visibility'] });
	await note('private', 'author', { text: 'visibility', visibility: 'specified', visibleUserIds: [userId('viewer')], tags: ['visibility'] });
	await note('unrelated', 'author', { text: 'visibility', visibility: 'specified', visibleUserIds: [userId('other')], tags: ['visibility'] });
	await note('mentioned', 'author', { text: 'visibility', visibility: 'followers', mentions: [userId('viewer')], tags: ['visibility'] });
	await note('own', 'viewer', { text: 'visibility', visibility: 'specified', tags: ['visibility'] });
	await note('localReply', 'author', { text: 'visibility', visibility: 'followers', replyId: noteId('own'), tags: ['visibility'] });
	await note('blockedHost', 'hostBlocked', { text: 'moderation', tags: ['moderation'] });
	await note('suspended', 'suspended', { text: 'moderation', tags: ['moderation'] });
	await note('blocker', 'blocker', { text: 'moderation', tags: ['moderation'] });
	await note('muted', 'muted', { text: 'moderation', tags: ['moderation'] });
	await note('mutedHost', 'mutedRemote', { text: 'moderation', tags: ['moderation'] });
	await note('moderationOther', 'other', { text: 'moderation', tags: ['moderation'] });
	await note('replySuspended', 'author', { text: 'moderation', tags: ['moderation'], replyId: noteId('suspended') });
	await note('renoteBlockedHost', 'author', { text: 'moderation', tags: ['moderation'], renoteId: noteId('blockedHost') });
	await note('replyBlocker', 'author', { text: 'moderation', tags: ['moderation'], replyId: noteId('blocker') });
	await note('renoteReplyBlocker', 'author', { text: 'moderation', tags: ['moderation'], renoteId: noteId('replyBlocker') });
	await note('reply', 'author', { text: 'flags', tags: ['flags'], replyId: noteId('alpha') });
	await note('renote', 'author', { text: 'flags', tags: ['flags'], renoteId: noteId('beta') });
	await note('files', 'author', { text: 'flags', tags: ['flags'], fileIds: ['missingfile'] });
	await note('poll', 'author', { text: 'flags', tags: ['flags'], hasPoll: true });
	await manager.getRepository(MiPoll).insert({
		noteId: noteId('poll'), userId: userId('author'), userHost: null, choices: ['first', 'second'], votes: [0, 0], multiple: false, noteVisibility: 'public',
	});
	if (enablePgroonga) {
		await manager.query('CREATE EXTENSION pgroonga');
		await manager.query('CREATE INDEX note_search_test_pgroonga ON note USING pgroonga (text)');
	}
}

beforeAll(async () => {
	db = await createTestDatabase();
	await migrateDatabase(db.config.database);
	resources = await connectResources(db.config, createTestLogger('note-search-sql', () => {}));
	await seed(resources.dataSource.manager, pgroonga);
	initialNotes = await resources.dataSource.getRepository(MiNote).find({ order: { id: 'ASC' } });
	if (verifySource) {
		sourceDb = await createTestDatabase();
		await migrateDatabase(sourceDb.config.database);
		sourceData = await createDataSource(sourceDb.config.database).initialize();
		await seed(sourceData.manager, pgroonga);
		sourceFactory = loadNoteSearchSource();
	}
});

afterAll(async () => {
	try {
		for (const server of servers.values()) {
			await closeHttp(server);
		}
	} finally {
		await resources?.close();
		await sourceData?.destroy();
		await db?.close();
		await sourceDb?.close();
	}
	if (verifySource && observationsPath) {
		writeFileSync(observationsPath, JSON.stringify({ pgroonga, observations }, null, 2) + '\n');
	}
});

type Endpoint = 'search' | 'search-by-tag';

async function post(endpoint: Endpoint, input: object, options: { provider?: string; viewer?: Username; access?: boolean; bearer?: string } = {}) {
	const { provider, viewer, access, bearer } = options;
	let server = servers.get(provider);
	if (!server) {
		const config = { ...db.config, fulltextSearch: provider === undefined ? undefined : { provider } };
		server = await listenHttp(createBackendHttpApp(resources, config), { port: 0 });
		servers.set(provider, server);
	}
	const credential = bearer ?? (access ? accessToken : viewer ? token(viewer) : undefined);
	const response = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/notes/${endpoint}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', ...(credential ? { Authorization: `Bearer ${credential}` } : {}) },
		body: JSON.stringify(input),
	});
	return response;
}

async function source(endpoint: Endpoint, input: object, { provider, viewer, access }: { provider?: string; viewer?: Username; access?: boolean }) {
	if (!sourceFactory || !sourceData) {
		return;
	}
	const manager = sourceData.manager;
	const meta = await manager.getRepository(MiMeta).findOneByOrFail({ id: metaId });
	const user = viewer ?? (access ? 'viewer' : null);
	const actor = user ? await manager.getRepository(MiUser).findOneByOrFail({ id: userId(user) }) : null;
	return sourceFactory(manager, meta, codec.newId, provider)(endpoint, input, actor, access ? { permission: [] } : null);
}

async function recordObservation(endpoint: Endpoint, input: object, options: { provider?: string; viewer?: Username; access?: boolean }, runtime: unknown, upstream: unknown) {
	if (!verifySource || !observationsPath) {
		return;
	}
	const normalizedInput = Object.fromEntries(Object.entries(input).map(([key, value]) => {
		if (key === 'channelId' && value === channelId) {
			return [key, 'fixture-channel'];
		}
		if (key === 'userId' && typeof value === 'string') {
			return [key, usernames.find(name => userId(name) === value) ?? value];
		}
		return [key, typeof value === 'string' ? noteNames.get(value) ?? value : value];
	}));
	const { policies, ugcVisibilityForVisitor } = await resources.meta.fetch();
	observations.push({
		id: observations.length + 1, test: expect.getState().currentTestName, endpoint, input: normalizedInput,
		provider: options.provider ?? '(default)', viewer: options.viewer ?? (options.access ? 'viewer via unscoped token' : null),
		settings: { canSearchNotes: policies.canSearchNotes, ugcVisibilityForVisitor }, runtime, upstream,
	});
}

async function compare(endpoint: Endpoint, input: object, names: string[], options: {
	provider?: string; viewer?: Username; access?: boolean; upstream?: string[];
} = {}) {
	const response = await post(endpoint, input, options);
	expect(response.status, await response.clone().text()).toBe(200);
	const body = await response.json() as { id: string; text: string | null; user: { id: string }; replyId?: string; renoteId?: string }[];
	expect(body.map(row => row.id)).toEqual(names.map(noteId));
	const observed = await source(endpoint, input, options);
	if (observed) {
		expect(observed).toEqual({ status: 200, body: (options.upstream ?? names).map(name => ({ id: noteId(name) })) });
		if (Array.isArray(observed.body)) {
			await recordObservation(endpoint, input, options, { status: response.status, notes: body.map(note => noteNames.get(note.id)) },
				{ status: observed.status, notes: observed.body.map(note => noteNames.get(note.id)) });
		}
	}
	return body;
}

async function compareError(endpoint: Endpoint, input: object, status: number, code: string, options: {
	provider?: string; viewer?: Username; cause?: string;
} = {}) {
	const response = await post(endpoint, input, options);
	expect(response.status).toBe(status);
	const body = await response.json();
	expect(body.error.code).toBe(code);
	if (options.cause) {
		expect(body.error.info.e.message).toContain(options.cause);
	}
	const observed = await source(endpoint, input, options);
	if (observed) {
		expect(observed.status).toBe(status);
		expect(observed.body).toMatchObject({ error: { code, ...(options.cause ? { info: { e: { message: expect.stringContaining(options.cause) } } } : {}) } });
		expect(body.error.id).toBe('error' in observed.body && observed.body.error.id);
		if ('error' in observed.body) {
			const { error } = observed.body;
			await recordObservation(endpoint, input, options, { status: response.status, code: body.error.code, errorId: body.error.id },
				{ status: observed.status, code: error.code, errorId: error.id, driverError: error.info?.e?.code });
		}
	}
	return body.error;
}

async function settings(update: Partial<MiMeta>, run: () => Promise<unknown>) {
	const store = resources.dataSource.getRepository(MiMeta);
	const previous = await store.findOneByOrFail({ id: metaId });
	const sourceStore = sourceData?.getRepository(MiMeta);
	try {
		await store.update(metaId, update);
		await sourceStore?.update(metaId, update);
		await resources.meta.fetch(true);
		await run();
	} finally {
		await store.update(metaId, previous);
		await sourceStore?.update(metaId, previous);
		await resources.meta.fetch(true);
	}
}

test.each([undefined, 'sqlLike'])('fulltext matches case-insensitively with provider %s and ignores offset', async provider => {
	const rows = await compare('search', { query: 'mIxEd', offset: 2 }, ['gamma', 'beta', 'alpha', 'both'], { provider });
	expect(rows[0]).toMatchObject({ text: 'MIXED common tea', user: { id: userId('author') }, channelId });
});
test('LIKE treats percent, underscore and backslash literally and does not search content warnings', async () => {
	await compare('search', { query: '%_\\' }, ['literal']);
	await compare('search', { query: 'cwneedle' }, []);
	await compare('search', { query: '', limit: 1 }, ['poll']);
});
test('author takes precedence over channel, and host independently filters local and remote', async () => {
	await compare('search', { query: 'mixed', userId: userId('author'), channelId }, ['gamma', 'alpha', 'both']);
	await compare('search', { query: 'mixed', userId: null, channelId }, ['gamma']);
	await compare('search', { query: 'visibility', host: '.' }, ['home']);
	await compare('search', { query: 'visibility', host: 'remote.test' }, ['remote']);
	await compare('search', { query: 'visibility', host: 'REMOTE.test' }, []);
});
test('fulltext cursors, order, explicit bounds, and inclusive time range at fixture IDs', async () => {
	await compare('search', { query: 'mixed', sinceId: noteId('both'), limit: 1 }, ['alpha']);
	await compare('search', { query: 'mixed', untilId: noteId('gamma'), limit: 1 }, ['beta']);
	await compare('search', { query: 'mixed', sinceId: noteId('both'), untilId: noteId('gamma') }, ['beta', 'alpha']);
	await compare('search', { query: 'mixed', sinceId: noteId('both'), untilDate: noteDate('gamma') - 1 }, ['beta', 'alpha']);
	await compare('search', { query: 'mixed', sinceDate: noteDate('both') + 1, limit: 1 }, ['alpha']);
	await compare('search', { query: 'mixed', sinceDate: 0, untilDate: 0, limit: 1 }, ['gamma']);
	await compare('search', { query: 'mixed', rangeStartAt: noteDate('alpha'), rangeEndAt: noteDate('beta') }, ['beta', 'alpha']);
	await compare('search', { query: 'mixed', rangeStartAt: null, rangeEndAt: null, limit: 1 }, ['gamma']);
});
test('unknown provider yields an empty page and Meilisearch only leaves tag search registered', async () => {
	await compare('search', { query: 'mixed' }, [], { provider: 'future' });
	expect((await post('search', { query: 'mixed' }, { provider: 'meilisearch' })).status).toBe(404);
	await compare('search-by-tag', { tag: 'alpha' }, ['alpha', 'both'], { provider: 'meilisearch' });
});
test('single tag normalizes NFKC, takes precedence over query and is exact', async () => {
	await compare('search-by-tag', { tag: 'ＡＬＰＨＡ', query: [['gamma']] }, ['alpha', 'both']);
	await compare('search-by-tag', { tag: 'alp' }, []);
});
test('approved tag difference applies all requested tags and all OR groups', async () => {
	await compare('search-by-tag', { query: [['alpha', 'beta']] }, ['both'], { upstream: ['beta', 'both'] });
	await compare('search-by-tag', { query: [['gamma'], ['alpha', 'beta']] }, ['gamma', 'both'], { upstream: ['beta', 'both'] });
	await compare('search-by-tag', { query: [['alpha', 'alpha'], ['gamma']] }, ['gamma', 'alpha', 'both'], { upstream: ['gamma'] });
});
test('tag filters on reply, renote, attachments and poll; packing keeps joined contents', async () => {
	const replies = await compare('search-by-tag', { tag: 'flags', reply: true }, ['reply']);
	expect(replies[0]).toMatchObject({ replyId: noteId('alpha'), reply: { id: noteId('alpha') } });
	const renotes = await compare('search-by-tag', { tag: 'flags', renote: true }, ['renote']);
	expect(renotes[0]).toMatchObject({ renoteId: noteId('beta'), renote: { id: noteId('beta') } });
	await compare('search-by-tag', { tag: 'flags', withFiles: true }, ['files']);
	await compare('search-by-tag', { tag: 'flags', poll: true }, ['poll']);
	await compare('search-by-tag', { tag: 'flags', reply: false, renote: false, poll: false }, ['files']);
});
test('tag cursor takes ID bounds before date bounds and sorts a since-only page ascending', async () => {
	await compare('search-by-tag', { tag: 'common', sinceId: noteId('both'), untilDate: noteDate('beta') - 1, limit: 2 }, ['alpha', 'beta']);
	await compare('search-by-tag', { tag: 'common', sinceDate: noteDate('both') + 1, untilDate: noteDate('gamma') - 1 }, ['beta', 'alpha']);
});
test('validation precedes policy; malformed tags and normalized guard preserve fixed errors', async () => {
	await compareError('search', { query: 'mixed', limit: 101 }, 400, 'INVALID_PARAM', { viewer: 'denied' });
	await compareError('search', {}, 400, 'INVALID_PARAM');
	await compareError('search-by-tag', { query: [[]] }, 400, 'INVALID_PARAM');
	await compareError('search-by-tag', { tag: '' }, 400, 'INVALID_PARAM');
	await compareError('search-by-tag', { tag: 'fullwidth％' }, 500, 'INTERNAL_ERROR', { cause: 'Injection' });
});
test('fulltext policy applies to admin and root; tag search and unscoped credentials remain permitted', async () => {
	for (const viewer of ['denied', 'admin', 'root']) {
		await compareError('search', { query: 'mixed' }, 400, 'UNAVAILABLE', { viewer });
		await compare('search-by-tag', { tag: 'alpha' }, ['alpha', 'both'], { viewer });
	}
	await compare('search', { query: 'mixed', limit: 1 }, ['gamma'], { access: true });
	await compare('search-by-tag', { tag: 'alpha' }, ['alpha', 'both'], { access: true });
	await compare('search', { query: 'mixed', limit: 1 }, ['gamma'], { viewer: 'suspended' });
	await compare('search-by-tag', { tag: 'alpha' }, ['alpha', 'both'], { viewer: 'suspended' });
	const response = await post('search-by-tag', { tag: 'alpha' }, { bearer: 'invalid-note-search-token' });
	expect(response.status).toBe(401);
	expect(await response.json()).toMatchObject({ error: { code: 'AUTHENTICATION_FAILED' } });
	await settings({ policies: { canSearchNotes: false } }, async () => {
		await compareError('search', { query: 'mixed' }, 400, 'UNAVAILABLE');
		await compareError('search', { query: 'mixed' }, 400, 'UNAVAILABLE', { provider: 'future' });
		await compare('search-by-tag', { tag: 'alpha' }, ['alpha', 'both']);
	});
});
test.each(['search', 'search-by-tag'] as const)('%s checks publication and guest UGC policy', async endpoint => {
	const input = endpoint === 'search' ? { query: 'visibility' } : { tag: 'visibility' };
	await compare(endpoint, input, ['remote', 'home']);
	await compare(endpoint, input, ['localReply', 'own', 'mentioned', 'private', 'remote', 'home'], { viewer: 'viewer' });
	await compare(endpoint, input, ['localReply', 'mentioned', 'follower', 'remote', 'home'], { viewer: 'follower' });
	await settings({ ugcVisibilityForVisitor: 'local' }, async () => compare(endpoint, input, ['home']));
	await settings({ ugcVisibilityForVisitor: 'none' }, async () => {
		await compare(endpoint, input, []);
		await compare(endpoint, input, ['localReply', 'own', 'mentioned', 'private', 'remote', 'home'], { viewer: 'viewer' });
	});
});
test.each(['search', 'search-by-tag'] as const)('%s filters instance blocks, suspensions, blocks and mutes before limiting', async endpoint => {
	const input = endpoint === 'search' ? { query: 'moderation' } : { tag: 'moderation' };
	await compare(endpoint, input, ['renoteReplyBlocker', 'replyBlocker', 'moderationOther', 'mutedHost', 'muted', 'blocker']);
	await compare(endpoint, { ...input, limit: 1 }, ['moderationOther'], { viewer: 'viewer' });
});
test('both endpoints propagate a DB query failure and leave data intact', async () => {
	const manager = resources.dataSource.manager;
	expect(await manager.getRepository(MiNote).find({ order: { id: 'ASC' } })).toEqual(initialNotes);
	await manager.query('ALTER TABLE note RENAME TO note_search_failure');
	await sourceData?.query('ALTER TABLE note RENAME TO note_search_failure');
	try {
		await compareError('search', { query: 'mixed' }, 500, 'INTERNAL_ERROR', { cause: 'relation "note" does not exist' });
		await compareError('search-by-tag', { tag: 'alpha' }, 500, 'INTERNAL_ERROR', { cause: 'relation "note" does not exist' });
		await compare('search', { query: 'mixed' }, [], { provider: 'future' });
	} finally {
		await manager.query('ALTER TABLE note_search_failure RENAME TO note');
		await sourceData?.query('ALTER TABLE note_search_failure RENAME TO note');
	}
	expect(await manager.getRepository(MiNote).find({ order: { id: 'ASC' } })).toEqual(initialNotes);
});
test('PGroonga uses the real query operator or reports the missing extension', async () => {
	const provider = 'sqlPgroonga';
	if (!pgroonga) {
		await compareError('search', { query: 'tea OR coffee' }, 500, 'INTERNAL_ERROR', { provider, cause: 'operator does not exist' });
		return;
	}
	await compare('search', { query: 'tea OR coffee' }, ['gamma', 'beta', 'alpha', 'both'], { provider });
	await compare('search', { query: 'tea coffee' }, ['both'], { provider });
	await compare('search', { query: 'tea -coffee' }, ['gamma', 'alpha'], { provider });
	await compare('search', { query: 'TEA', userId: userId('author'), channelId, sinceId: noteId('both'), limit: 1 }, ['alpha'], { provider });
	await compare('search', { query: 'visibility' }, ['localReply', 'own', 'mentioned', 'private', 'remote', 'home'], { provider, viewer: 'viewer' });
	await compare('search', { query: 'moderation' }, ['moderationOther'], { provider, viewer: 'viewer' });
	await compare('search', { query: 'missingterm' }, [], { provider });
	await compareError('search', { query: 'tea' }, 400, 'UNAVAILABLE', { provider, viewer: 'denied' });
});
