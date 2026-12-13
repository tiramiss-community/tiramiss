/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { MiBlocking, MiChannel, MiChannelMuting, MiFollowing, MiMeta, MiMuting, MiNote, MiNoteReaction, MiPoll, MiRenoteMuting, MiUser, MiUserProfile } from 'backend-upstream/entities';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { createTestDatabase } from '../helpers/database.js';
import { createTestLogger } from '../helpers/logger.js';
import { createRelatedNotesSource } from '../helpers/related-notes-source.js';

const kinds = ['children', 'conversation', 'replies', 'renotes'] as const;
const cursorKinds = ['children', 'replies', 'renotes'] as const;
const codec = createIdCodec('aidx');
const firstDate = Date.UTC(2026, 0, 20);
const makeId = () => codec.newId(firstDate);
const users = { owner: makeId(), viewer: makeId(), stranger: makeId(), muted: makeId(), blocker: makeId(), suspended: makeId(), remote: makeId(), blockedHost: makeId(), mutedHost: makeId(), signin: makeId() };
type User = keyof typeof users;
type Kind = typeof kinds[number];
type View = { id: string; text: string | null; cw: string | null; visibility: string; replyId: string | null; renoteId: string | null;
	isHidden?: boolean; fileIds: string[]; visibleUserIds?: string[]; poll?: unknown; localOnly: boolean; channelId?: string;
	reply?: View | null; renote?: View | null; userId: string; user: { name: string | null }; reactionCount: number; reactions: Record<string, number>; myReaction?: string };
const ids: Record<string, string> = {};
const dates: Record<string, number> = {};
const nativeToken = (user: User) => `related-${users[user].slice(-8)}`;
const channelId = makeId();
const unknownId = makeId();
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let nextServer: ReturnType<typeof serve>;
let sourceServer: ReturnType<typeof serve>;
let meta: MiMeta;
const db = () => resources.dataSource.manager;
const notes = () => db().getRepository(MiNote);

async function settings(ugcVisibilityForVisitor: MiMeta['ugcVisibilityForVisitor']) {
	await db().getRepository(MiMeta).update(meta.id, { ugcVisibilityForVisitor });
	const saved = await resources.meta.fetch(true);
	Object.assign(meta, saved);
}

async function note(name: string, user: User, extra: Partial<MiNote> = {}) {
	const date = firstDate + Object.keys(ids).length * 60000;
	const id = codec.newId(date);
	dates[name] = date;
	ids[name] = id;
	const author = await db().getRepository(MiUser).findOneByOrFail({ id: users[user] });
	const reply = extra.replyId ? await notes().findOneByOrFail({ id: extra.replyId }) : null;
	const renote = extra.renoteId ? await notes().findOneByOrFail({ id: extra.renoteId }) : null;
	await notes().insert({
		id, text: name, userId: author.id, userHost: author.host, visibility: 'public',
		replyUserId: reply?.userId, replyUserHost: reply?.userHost, renoteUserId: renote?.userId, renoteUserHost: renote?.userHost, ...extra,
	});
	return id;
}

async function request(server: ReturnType<typeof serve>, kind: Kind, input: object, token?: string) {
	const address = server.address() as { port: number };
	const response = await fetch(`http://127.0.0.1:${address.port}/api/notes/${kind}`, {
		method: 'POST', body: JSON.stringify(input), headers: {
			'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}),
		},
	});
	return { status: response.status, body: await response.json() };
}

function select({ id, text, cw, visibility, isHidden, fileIds, visibleUserIds, poll, localOnly, channelId, replyId, renoteId, userId, user, reply, renote, reactionCount, reactions, myReaction }: View): unknown {
	return { id, text, cw, visibility, isHidden, fileIds, visibleUserIds, poll, localOnly, channelId, replyId, renoteId, userId, authorName: user.name, reactionCount, reactions, myReaction,
		reply: reply ? select(reply) : reply, renote: renote ? select(renote) : renote };
}

function compareResponses(kind: Kind, input: object, user?: User) {
	const token = user ? nativeToken(user) : undefined;
	return Promise.all([request(sourceServer, kind, input, token), request(nextServer, kind, input, token)]);
}

async function compare(kind: Kind, input: object, user?: User, expected?: string[]) {
	const [source, next] = await compareResponses(kind, input, user);
	expect(source.status, JSON.stringify(source.body)).toBe(200);
	expect(next.status, JSON.stringify(next.body)).toBe(200);
	const sourceRows = source.body as View[];
	const rows = next.body as View[];
	expect(rows.map(select), JSON.stringify({ kind, input, user })).toEqual(sourceRows.map(select));
	if (expected) {
		expect(rows.map(row => row.id)).toEqual(expected.map(name => ids[name]));
	}
	return rows;
}

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createTestLogger('related-notes', () => {}));
	meta = { ...await resources.meta.fetch() };
	await db().getRepository(MiMeta).update(meta.id, { blockedHosts: ['blocked.test'], enableReactionsBuffering: false });
	await settings('all');

	for (const [user, id] of Object.entries(users)) {
		const hosts: Partial<Record<string, string>> = { remote: 'remote.test', blockedHost: 'sub.blocked.test', mutedHost: 'muted.test' };
		await db().getRepository(MiUser).insert({
			id, username: user, usernameLower: user.toLowerCase(), host: hosts[user] ?? null, token: nativeToken(user as User),
			isSuspended: user === 'suspended', requireSigninToViewContents: user === 'signin',
		});
		await db().getRepository(MiUserProfile).insert({ userId: id, mutedInstances: user === 'viewer' ? ['muted.test'] : [] });
	}
	await db().getRepository(MiFollowing).insert({ id: makeId(), followerId: users.viewer, followeeId: users.owner });
	await db().getRepository(MiMuting).insert({ id: makeId(), muterId: users.viewer, muteeId: users.muted, expiresAt: new Date(firstDate) });
	await db().getRepository(MiBlocking).insert([
		{ id: makeId(), blockerId: users.blocker, blockeeId: users.viewer },
		{ id: makeId(), blockerId: users.viewer, blockeeId: users.stranger },
	]);
	await db().getRepository(MiRenoteMuting).insert({ id: makeId(), muterId: users.viewer, muteeId: users.owner });
	await db().getRepository(MiChannel).insert({ id: channelId, userId: users.owner, name: 'Related notes' });
	await db().getRepository(MiChannelMuting).insert({ id: makeId(), userId: users.viewer, channelId });

	const target = await note('target', 'owner', { localOnly: true });
	const replyId = await note('reply', 'owner', { replyId: target });
	const renoteId = target;
	await note('grandchild', 'owner', { replyId });
	await note('renote', 'owner', { renoteId, text: null });
	await note('quote-text', 'owner', { renoteId });
	await note('quote-cw', 'owner', { renoteId, text: null, cw: 'warning' });
	await note('quote-file', 'owner', { renoteId, text: null, fileIds: [makeId()] });
	const noteId = await note('quote-poll', 'owner', { renoteId, text: null, hasPoll: true });
	await db().getRepository(MiPoll).insert({ noteId, userId: users.owner, noteVisibility: 'public', choices: ['one', 'two'], votes: [0, 1], multiple: false });
	await note('quote-reply', 'owner', { renoteId, replyId, text: null });
	await note('both', 'owner', { renoteId, replyId: target });
	await note('home', 'owner', { replyId: target, visibility: 'home', channelId });
	await note('foreign', 'remote', { replyId: target, renoteId });
	await note('owner-followers', 'owner', { replyId: target, visibility: 'followers' });
	await note('viewer-own', 'viewer', { replyId: target, visibility: 'specified' });
	await note('specified-for-viewer', 'owner', { replyId: target, visibility: 'specified', visibleUserIds: [users.viewer] });
	await note('mentioned-but-hidden', 'owner', { replyId: target, visibility: 'specified', mentions: [users.viewer] });
	await note('followers-for-reply-author', 'stranger', { replyId: target, visibility: 'followers' });
	await note('blocked-by-viewer', 'stranger', { replyId: target });
	await note('signin-author', 'signin', { replyId: target });
	for (const user of ['muted', 'blocker', 'mutedHost', 'blockedHost', 'suspended'] as const) {
		await note(user, user, { replyId: target, renoteId });
	}
	const mutedAncestor = await note('muted-ancestor', 'muted', { replyId: ids['owner-followers'] });
	await note('muted-chain-tip', 'owner', { replyId: mutedAncestor });
	await note('quote-muted-reply', 'owner', { replyId: target, renoteId: ids['muted-chain-tip'] });
	await note('quote-muted-author', 'owner', { replyId: target, renoteId: ids.muted });
	await note('quote-suspended-author', 'owner', { replyId: target, renoteId: ids.suspended });
	await note('quote-blockedhost-author', 'owner', { replyId: target, renoteId: ids.blockedHost });
	await note('private-target', 'owner', { visibility: 'specified', visibleUserIds: [users.owner] });
	await note('private-reply', 'owner', { replyId: ids['private-target'] });
	await note('private-quote', 'owner', { renoteId: ids['private-target'] });

	const next = createBackendHttpApp(resources, database.config);
	const source = createRelatedNotesSource(db(), codec, meta, resources.reactionsRedis);
	nextServer = serve({ fetch: next.fetch, hostname: '127.0.0.1', port: 0 });
	sourceServer = serve({ fetch: source.fetch, hostname: '127.0.0.1', port: 0 });
	await Promise.all([once(nextServer, 'listening'), once(sourceServer, 'listening')]);
});

afterAll(async () => {
	await Promise.all([sourceServer, nextServer].map(server => server && new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))));
	await resources?.close();
	await database?.close();
});

test('direct children and Renotes honor the entry-specific quote predicate and avoid duplicate rows', async () => {
	const input = { noteId: ids.target, sinceId: ids.target, untilId: ids.home, limit: 100 };
	await compare('children', input, undefined, ['both', 'quote-poll', 'quote-file', 'quote-text', 'reply']);
	await compare('replies', input, undefined, ['both', 'reply']);
	await compare('renotes', input, undefined, ['both', 'quote-reply', 'quote-poll', 'quote-file', 'quote-cw', 'quote-text', 'renote']);
	await compare('children', { noteId: ids.reply }, undefined, ['quote-reply', 'grandchild']);
});

test.each(cursorKinds)('%s preserves exclusive ID/date bounds, input precedence, order, and limit', async kind => {
	for (const input of [
		{ limit: 2 },
		{ sinceId: ids.target, limit: 2 },
		{ untilId: ids.home },
		{ sinceId: ids.reply, untilId: ids.home },
		{ sinceDate: dates.reply + 1, untilDate: dates.home - 1 },
		{ sinceDate: dates.reply - 1, limit: 4 },
		{ untilDate: dates.home - 1 },
		{ sinceDate: 0, untilDate: dates.home - 1 },
		{ sinceId: ids.target, untilDate: dates.reply },
		{ untilId: ids.home, sinceDate: dates.home },
	]) {
		await compare(kind, { noteId: ids.target, ...input }, 'viewer');
	}
});

test('guest, owner and signed-in third parties apply candidate visibility and relationship filters', async () => {
	for (const kind of cursorKinds) {
		const input = { noteId: ids.target, limit: 100 };
		for (const user of [undefined, 'owner', 'viewer', 'stranger'] as const) {
			const actual = (await compare(kind, input, user)).map(row => row.id);
			expect(actual).not.toContain(ids.suspended);
			expect(actual).not.toContain(ids.blockedHost);
			if (user === 'viewer') {
				for (const name of ['muted', 'blocker', 'mutedHost', 'quote-muted-reply', 'quote-muted-author']) {
					expect(actual).not.toContain(ids[name]);
				}
				expect(actual).toContain(ids.foreign);
				expect(actual).toContain(ids[kind === 'renotes' ? 'renote' : 'home']);
				if (kind !== 'renotes') {
					expect(actual).toEqual(expect.arrayContaining(['owner-followers', 'viewer-own', 'specified-for-viewer', 'mentioned-but-hidden', 'blocked-by-viewer'].map(name => ids[name])));
				}
			}
		}
	}
});

test('conversation walks nearest first, skips offset, and lets the packer hide ancestors', async () => {
	const input = { noteId: ids['muted-chain-tip'] };
	for (const user of [undefined, 'owner', 'viewer', 'stranger'] as const) {
		const actual = await compare('conversation', input, user, ['muted-ancestor', 'owner-followers', 'target']);
		expect(actual[0].text).toBe('muted-ancestor');
		expect(actual[1].isHidden).toBe(user === undefined || user === 'stranger' ? true : undefined);
	}
	await compare('conversation', { ...input, offset: 1, limit: 1 }, 'viewer', ['owner-followers']);
	await compare('conversation', { ...input, offset: -4, limit: 1 }, 'viewer', ['muted-ancestor']);
	await compare('conversation', { ...input, offset: 100, sinceId: ids.target }, 'viewer', []);
});

test('selection does not gate the requested target by visibility', async () => {
	const input = { noteId: ids['private-target'] };
	for (const user of [undefined, 'viewer', 'owner'] as const) {
		const replies = await compare('replies', input, user, ['private-reply']);
		const renotes = await compare('renotes', input, user, ['private-quote']);
		expect(replies[0].reply?.isHidden).toBe(user === 'owner' ? undefined : true);
		expect(renotes[0].renote?.isHidden).toBe(user === 'owner' ? undefined : true);
	}
	await compare('conversation', { noteId: ids['private-reply'] }, undefined, ['private-target']);
	await compare('children', input, undefined, ['private-quote', 'private-reply']);
});

test('guest local keeps remote rows, while none suppresses results in all four endpoints', async () => {
	try {
		await settings('local');
		for (const kind of cursorKinds) {
			expect((await compare(kind, { noteId: ids.target, limit: 100 })).map(row => row.id)).toContain(ids.foreign);
		}
		await compare('conversation', { noteId: ids.foreign }, undefined, ['target']);
		await settings('none');
		for (const kind of kinds) {
			await compare(kind, { noteId: kind === 'conversation' ? unknownId : ids.target }, undefined, []);
		}
		const [source, next] = await compareResponses('renotes', { noteId: unknownId });
		expect(source.status).toBe(400);
		expect(next).toEqual(source);
		await compare('conversation', { noteId: ids.foreign }, 'viewer', ['target']);
	} finally {
		await settings('all');
	}
});

test('unknown and deleted targets preserve the entry-specific results and exact NO_SUCH_NOTE bodies', async () => {
	const target = await note('deleted', 'owner');
	const remainingReply = await note('deleted-reply', 'owner', { replyId: target });
	await note('deleted-renote', 'owner', { renoteId: target });
	await notes().delete({ id: target });
	await compare('conversation', { noteId: remainingReply }, 'viewer', []);
	const children = await compare('children', { noteId: target }, undefined, ['deleted-renote', 'deleted-reply']);
	expect(children[0].renote).toBeNull();
	expect(children[1].reply).toBeNull();
	const replies = await compare('replies', { noteId: target }, undefined, ['deleted-reply']);
	expect(replies[0].reply).toBeNull();
	for (const kind of ['children', 'replies'] as const) {
		await compare(kind, { noteId: unknownId }, undefined, []);
	}
	for (const id of [target, unknownId]) {
		for (const [kind, errorId] of [
			['conversation', 'e1035875-9551-45ec-afa8-1ded1fcb53c8'], ['renotes', '12908022-2e21-46cd-ba6a-3edaf6093f46'],
		] as const) {
			const [source, next] = await compareResponses(kind, { noteId: id }, 'viewer');
			expect(source).toEqual({ status: 400, body: { error: { message: 'No such note.', code: 'NO_SUCH_NOTE', id: errorId, kind: 'client' } } });
			expect(next).toEqual(source);
		}
	}
});

test('invalid credentials and invalid inputs fail before selection', async () => {
	for (const kind of kinds) {
		for (const input of [{}, { noteId: 'invalid-id' }, { noteId: ids.target, limit: 101 }, { noteId: ids.target, limit: 0 }]) {
			const [source, next] = await compareResponses(kind, input);
			expect(source).toMatchObject({ status: 400, body: { error: { code: 'INVALID_PARAM' } } });
			expect(next).toMatchObject(source);
		}
		const input = { noteId: ids.target };
		const [source, next] = await Promise.all([sourceServer, nextServer].map(server => request(server, kind, input, 'invalid-token')));
		expect(source).toMatchObject({ status: 401, body: { error: { code: 'AUTHENTICATION_FAILED' } } });
		expect(next).toMatchObject(source);
	}
});

test('conversation honors a limit of 100 and offsets above 64 without expanding every reply inside each output', async () => {
	let parent = await note('chain-root', 'owner');
	for (let depth = 1; depth <= 101; depth++) {
		parent = await note(`chain-${depth}`, 'owner', { replyId: parent });
	}
	const defaultPage = await compare('conversation', { noteId: parent }, 'viewer');
	expect(defaultPage).toHaveLength(10);
	const fullPage = await compare('conversation', { noteId: parent, limit: 100 }, 'viewer');
	expect(fullPage).toHaveLength(100);
	expect(fullPage[0].id).toBe(ids['chain-100']);
	expect(fullPage[0].reply?.reply).toBeUndefined();
	await compare('conversation', { noteId: parent, offset: 99 }, 'viewer', ['chain-1', 'chain-root']);
});

test('a missing Poll fails the whole response in both implementations', async () => {
	const target = await note('bad-poll-target', 'owner');
	const quote = await note('bad-poll-quote', 'owner', { renoteId: target, hasPoll: true });
	await note('bad-poll-good-sibling', 'owner', { renoteId: target });
	try {
		const [source, next] = await compareResponses('children', { noteId: target });
		expect(source).toEqual({ status: 500, body: { error: { code: 'INTERNAL_ERROR' } } });
		expect(next).toMatchObject(source);
	} finally {
		await notes().delete({ id: quote });
	}
});

test('the existing per-root depth budget fails the whole page only once an individual reference exceeds 64 levels', async () => {
	const target = await note('budget-target', 'owner');
	let original = await note('depth-1', 'owner');
	for (let depth = 2; depth <= 63; depth++) {
		original = await note(`depth-${depth}`, 'owner', { renoteId: original });
	}
	await note('budget-good', 'owner', { replyId: target, renoteId: original });
	await compare('replies', { noteId: target }, undefined, ['budget-good']);

	const deeper = await note('depth-64', 'owner', { renoteId: original });
	await note('budget-overflow', 'owner', { replyId: target, renoteId: deeper });
	const [source, next] = await compareResponses('replies', { noteId: target });
	expect(source.status).toBe(200);
	expect(source.body).toHaveLength(2);
	expect(next).toMatchObject({ status: 500, body: { error: { code: 'INTERNAL_ERROR', info: { e: { message: 'NOTE_READ_BUDGET' } } } } });
});

test('a page with 100 replies and more than 256 distinct reference rows keeps every root', async () => {
	const target = await note('wide-target', 'owner');
	const roots: string[] = [];
	for (let index = 0; index < 100; index++) {
		const replyId = await note(`wide-older-${index}`, 'owner');
		const renoteId = await note(`wide-original-${index}`, 'owner', { replyId });
		const name = `wide-reply-${index}`;
		await note(name, 'owner', { replyId: target, renoteId });
		roots.unshift(name);
	}
	const rows = await compare('replies', { noteId: target, limit: 100 }, 'viewer', roots);
	expect(rows.map(row => row.renote?.reply?.id)).toEqual(roots.map(name => ids[name.replace('wide-reply', 'wide-older')]));
});

test('conversation fails on a cycle encountered within the requested ancestors', async () => {
	const root = await note('cycle-first', 'owner');
	const tip = await note('cycle-second', 'owner', { replyId: root });
	await notes().update({ id: root }, { replyId: tip, replyUserId: users.owner });
	const [source, next] = await compareResponses('conversation', { noteId: tip, limit: 3 });
	expect(source.status).toBe(200);
	expect((source.body as View[]).map(row => row.id)).toEqual([root, tip, root]);
	expect(next).toMatchObject({ status: 500, body: { error: { code: 'INTERNAL_ERROR', info: { e: { message: 'NOTE_REFERENCE_CYCLE' } } } } });
});

test.each([false, true])('related Note packMany reaction hints with buffering=%s', async buffering => {
	const suffix = buffering ? 'buffered' : 'saved';
	const target = await note(`reaction-target-${suffix}`, 'owner', {
		reactions: { '👍': 1 }, reactionAndUserPairCache: buffering ? [`${users.viewer}/👍`] : [],
	});
	const parent = await note(`reaction-parent-${suffix}`, 'owner');
	const quote = await note(`reaction-quote-${suffix}`, 'owner', { replyId: parent, renoteId: target, reactions: { '👍': 1 } });
	const react = (noteId: string) => db().getRepository(MiNoteReaction).insert({
		id: makeId(), noteId, userId: users.viewer, reaction: '👍',
	});
	await react(target);
	await react(quote);

	try {
		await db().getRepository(MiMeta).update(meta.id, { enableReactionsBuffering: buffering });
		await settings('all');
		if (buffering) {
			await resources.reactionsRedis.hset(`reactionsBufferDeltas:${target}`, '🎉', 1);
			await resources.reactionsRedis.zadd(`reactionsBufferPairs:${target}`, 1, `${users.viewer}/🎉`);
		}

		for (const kind of cursorKinds) {
			const [row] = await compare(kind, { noteId: kind === 'renotes' ? target : parent }, 'viewer');
			expect(row.id).toBe(quote);
			expect(row.myReaction).toBe('👍');
			expect(row.renote?.myReaction).toBeUndefined();
			expect(row.renote?.reactionCount).toBe(1);
		}

		const pure = await note(`reaction-pure-${suffix}`, 'owner', { text: null, renoteId: target, reactions: { '👍': 1 } });
		await react(pure);
		const [pureRow, quoteRow] = await compare('renotes', { noteId: target }, 'viewer');
		expect(pureRow.id).toBe(pure);
		expect(pureRow.myReaction).toBeUndefined();
		for (const row of [pureRow, quoteRow]) {
			expect(row.renote?.myReaction).toBe(buffering ? '🎉' : '👍');
			expect(row.renote?.reactionCount).toBe(buffering ? 2 : 1);
		}

		const tip = await note(`reaction-tip-${suffix}`, 'owner', { replyId: pure });
		const [ancestor] = await compare('conversation', { noteId: tip }, 'viewer');
		expect(ancestor.id).toBe(pure);
		expect(ancestor.myReaction).toBe('👍');
		expect(ancestor.renote?.myReaction).toBeUndefined();
		expect(ancestor.renote?.reactionCount).toBe(1);
	} finally {
		await resources.reactionsRedis.del(`reactionsBufferDeltas:${target}`, `reactionsBufferPairs:${target}`);
		await db().getRepository(MiMeta).update(meta.id, { enableReactionsBuffering: false });
		await settings('all');
	}
});

test.each(cursorKinds)('%s preserves joined Note and root author snapshots after selection', async kind => {
	const repository = notes();
	const userId = makeId();
	const username = `snapshot-${kind}`;
	await db().getRepository(MiUser).insert({ id: userId, username, usernameLower: username, name: 'selected author' });
	const replyId = await note(`snapshot-reply-${kind}`, 'owner');
	const renoteId = await note(`snapshot-renote-${kind}`, 'owner');
	const root = await note(`snapshot-root-${kind}`, 'stranger', { userId, replyId, renoteId });
	let markSelected!: () => void;
	let continuePacking!: () => void;
	const reached = new Promise<void>(resolve => {
		markSelected = resolve;
	});
	const release = new Promise<void>(resolve => {
		continuePacking = resolve;
	});
	let selections = 0;

	const original = repository.createQueryBuilder.bind(repository);
	const spy = vi.spyOn(repository, 'createQueryBuilder').mockImplementation((...args) => {
		const query = original(...args);
		if (args[0] === 'note') {
			const getMany = query.getMany.bind(query);
			query.getMany = async () => {
				const rows = await getMany();
				if (++selections === 2) {
					markSelected();
				}
				await release;
				return rows;
			};
		}
		return query;
	});
	const pending = compare(kind, { noteId: kind === 'renotes' ? renoteId : replyId });
	try {
		await Promise.race([reached, pending.then(() => {
			throw new Error('Both queries must reach selection');
		})]);
		await db().getRepository(MiUser).update(userId, { name: 'updated author', requireSigninToViewContents: true });
		await repository.delete([replyId, renoteId]);
		continuePacking();

		expect(await pending).toMatchObject([{
			id: root, text: `snapshot-root-${kind}`, user: { id: userId, name: 'selected author' },
			reply: { id: replyId, text: `snapshot-reply-${kind}` },
			renote: { id: renoteId, text: `snapshot-renote-${kind}` },
		}]);
	} finally {
		continuePacking();
		await pending.catch(() => {});
		spy.mockRestore();
	}
});

test('viewer reaction lookup failure applies only when packMany needs a database lookup', async () => {
	const target = await note('reaction-lookup-target', 'owner');
	const reply = await note('reaction-lookup-reply', 'owner', {
		replyId: target, reactions: { '👍': 1 }, reactionAndUserPairCache: [`${users.viewer}/👍`],
	});
	const usersReactions = db().getRepository(MiNoteReaction);
	const spy = vi.spyOn(usersReactions, 'findBy').mockRejectedValue(new Error('reaction lookup unavailable'));
	try {
		const [row] = await compare('replies', { noteId: target }, 'viewer');
		expect(row.myReaction).toBe('👍');

		await notes().update(reply, { reactionAndUserPairCache: [] });
		const [source, next] = await compareResponses('replies', { noteId: target }, 'viewer');
		expect(source).toEqual({ status: 500, body: { error: { code: 'INTERNAL_ERROR' } } });
		expect(next).toMatchObject(source);
	} finally {
		spy.mockRestore();
	}
});
