/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterAll, beforeAll, expect, test } from 'vitest';
import { MiBlocking, MiChannel, MiChannelMuting, MiMeta, MiMuting, MiNote, MiPoll, MiRenoteMuting, MiUser, MiUserProfile } from 'backend-upstream/entities';
import { createBackendHttpApp } from '../../src/composition/note-http.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { createTestLogger } from '../helpers/logger.js';
import { createTestDatabase } from '../helpers/database.js';
import { createPublicTimelineSource } from '../helpers/public-timelines-source.js';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let app: ReturnType<typeof createBackendHttpApp>;
const codec = createIdCodec('aidx');
const at = Date.UTC(2026, 0, 20);
const id = () => codec.newId(at);
const users = { viewer: id(), owner: id(), other: id(), remote: id(), muted: id(), blocker: id(), suspended: id(), blockedHost: id(), mutedHost: id(), renoteMuted: id() };
const token = 'tl00000000000001';
const ids: Record<string, string> = {};
const dates: Record<string, number> = {};
const channel = id();
const db = () => resources.dataSource.manager;
const settings = async (values: Partial<MiMeta>) => {
	await db().getRepository(MiMeta).update((await resources.meta.fetch()).id, values);
	return resources.meta.fetch(true);
};

async function note(name: string, user: keyof typeof users, extra: Partial<MiNote> = {}) {
	const date = at + Object.keys(ids).length * 60000;
	const noteId = codec.newId(date);
	dates[name] = date;
	ids[name] = noteId;
	const author = await db().getRepository(MiUser).findOneByOrFail({ id: users[user] });
	const target = await Promise.all([extra.replyId, extra.renoteId].map(id => id ? db().getRepository(MiNote).findOneByOrFail({ id }) : null));
	await db().getRepository(MiNote).insert({
		id: noteId, userId: author.id, userHost: author.host, text: name, visibility: 'public',
		replyUserId: target[0]?.userId, replyUserHost: target[0]?.userHost,
		renoteUserId: target[1]?.userId, renoteUserHost: target[1]?.userHost, renoteChannelId: target[1]?.channelId,
		...extra,
	});
}

const timelines = ['localTimeline', 'localTimelineWithFiles', 'localTimelineWithReplies', `localTimelineWithReplyTo:${users.viewer}`];

async function lists(values: Record<string, string[]> = {}) {
	for (const name of timelines) {
		await resources.timelinesRedis.del(`list:${name}`);
		if (values[name]?.length) {
			await resources.timelinesRedis.rpush(`list:${name}`, ...values[name]);
		}
	}
}

async function request(timeline: 'local' | 'global', input: unknown, authenticated: boolean) {
	return app.request(`/api/notes/${timeline}-timeline`, {
		method: 'POST', body: JSON.stringify({ ...input as object, ...(authenticated ? { i: token } : {}) }),
	});
}

async function compare(timeline: 'local' | 'global', input: unknown, authenticated: boolean, expected?: string[]) {
	const source = createPublicTimelineSource(db(), resources.timelinesRedis, codec.newId, await resources.meta.fetch());
	const observed = await source[timeline].handle(structuredClone(input), authenticated ? users.viewer : null);
	const response = await request(timeline, input, authenticated);
	expect(response.status, JSON.stringify(await response.clone().json())).toBe(200);
	const notes = await response.json() as { id: string; reply?: { id: string }; renote?: { id: string } }[];
	expect(notes.map(row => row.id)).toEqual(observed);
	if (expected) {
		expect(observed).toEqual(expected);
	}
	return notes;
}

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	const prefix = `${database.config.redis.prefix}-public-tl`;
	database.config.redisForTimelines = { ...database.config.redis, db: 6, prefix, keyPrefix: `${prefix}:` };
	resources = await connectResources(database.config, createTestLogger('public-timelines', () => {}));
	app = createBackendHttpApp(resources, database.config);
	for (const [username, userId] of Object.entries(users)) {
		const host = ({ remote: 'remote.test', blockedHost: 'sub.blocked.test', mutedHost: 'muted.test' } as Record<string, string>)[username] ?? null;
		await db().getRepository(MiUser).insert({
			id: userId, username, usernameLower: username.toLowerCase(), host,
			isSuspended: username === 'suspended', token: username === 'viewer' ? token : null,
		});
	}
	await db().getRepository(MiUserProfile).insert({ userId: users.viewer, mutedInstances: ['muted.test'] });
	await db().getRepository(MiMuting).insert({ id: id(), muterId: users.viewer, muteeId: users.muted });
	await db().getRepository(MiBlocking).insert([
		{ id: id(), blockerId: users.blocker, blockeeId: users.viewer },
		{ id: id(), blockerId: users.viewer, blockeeId: users.other },
	]);
	await db().getRepository(MiRenoteMuting).insert({ id: id(), muterId: users.viewer, muteeId: users.renoteMuted });
	await db().getRepository(MiChannel).insert({ id: channel, userId: users.owner, name: 'Muted channel' });
	await db().getRepository(MiChannelMuting).insert({ id: id(), userId: users.viewer, channelId: channel });
	await settings({ policies: { ltlAvailable: true, gtlAvailable: true }, blockedHosts: ['blocked.test'], ugcVisibilityForVisitor: 'all' });
	await note('older', 'owner');
	await note('self', 'viewer');
	await note('remote', 'remote');
	await note('public-local-only', 'owner', { localOnly: true });
	await note('reply-to-viewer', 'owner', { replyId: ids.self });
	await note('self-reply', 'owner', { replyId: ids.older });
	await note('reply-to-remote', 'owner', { replyId: ids.remote });
	await note('nonpublic', 'owner', { visibility: 'home' });
	await note('followers', 'owner', { visibility: 'followers' });
	await note('specified', 'owner', { visibility: 'specified' });
	await note('channel', 'owner', { channelId: channel });
	await note('quote-channel', 'owner', { renoteId: ids.channel });
	await note('muted', 'muted');
	await note('blocker', 'blocker');
	await note('suspended', 'suspended');
	await note('blocked-host', 'blockedHost');
	await note('muted-host', 'mutedHost');
	await note('other', 'other');
	await note('reply-muted', 'owner', { replyId: ids.muted });
	await note('reply-suspended', 'owner', { replyId: ids.suspended });
	await note('reply-blocked-host', 'owner', { replyId: ids['blocked-host'] });
	await note('reply-muted-host', 'owner', { replyId: ids['muted-host'] });
	await note('quote-blocker', 'owner', { renoteId: ids.blocker });
	await note('quote-reply-muted', 'owner', { renoteId: ids['reply-muted'] });
	await note('quote-reply-suspended', 'owner', { renoteId: ids['reply-suspended'] });
	await note('quote-reply-blocked-host', 'owner', { renoteId: ids['reply-blocked-host'] });
	await note('quote-reply-muted-host', 'owner', { renoteId: ids['reply-muted-host'] });
	await note('renote', 'owner', { renoteId: ids.older, text: null });
	await note('renote-muted', 'renoteMuted', { renoteId: ids.older, text: null });
	await note('quote-cw', 'renoteMuted', { renoteId: ids.older, text: null, cw: 'warning' });
	await note('quote-file', 'owner', { renoteId: ids.older, text: null, fileIds: [id()] });
	await note('quote-poll', 'owner', { renoteId: ids.older, text: null, hasPoll: true });
	await db().getRepository(MiPoll).insert({ noteId: ids['quote-poll'], choices: ['one', 'two'], votes: [0, 0], multiple: false, noteVisibility: 'public', userId: users.owner });
	await note('newest', 'owner');
});

afterAll(async () => {
	await resources?.close();
	await database?.close();
});

test.each([false, true])('DB path matches both entry points for authenticated=%s', async authenticated => {
	await settings({ enableFanoutTimeline: false, enableFanoutTimelineDbFallback: false, ugcVisibilityForVisitor: 'all' });
	for (const kind of ['local', 'global'] as const) {
		for (const input of [{ limit: 100 }, { withReplies: true, limit: 100 }, { withFiles: true }, { withRenotes: false, limit: 100 },
			{ sinceId: ids.self, limit: 2 }, { untilId: ids.suspended, limit: 4 }, { sinceId: ids.self, untilId: ids.newest },
			{ sinceDate: dates.older + 10, untilDate: dates.remote - 10 }, { sinceId: ids.older, untilDate: dates.remote - 10 }]) {
			await compare(kind, input, authenticated);
		}
	}
});

test.each(['all', 'local', 'none'] as const)('visitor UGC=%s matches direct DB and fanout', async ugcVisibilityForVisitor => {
	for (const enableFanoutTimeline of [false, true]) {
		await settings({ ugcVisibilityForVisitor, enableFanoutTimeline, enableFanoutTimelineDbFallback: true });
		await lists({ localTimeline: [ids.older, ids.newest, ids['reply-blocked-host'], ids.suspended] });
		await compare('local', { withReplies: true, limit: 100 }, false);
		await compare('global', { limit: 100 }, false);
		await compare('local', { withReplies: true, limit: 100 }, true);
	}
});

test('fanout overlaps, missing IDs, partial batches and fallback bounds', async () => {
	await settings({ enableFanoutTimeline: true, ugcVisibilityForVisitor: 'all' });
	await lists({
		localTimeline: [ids['self-reply'], ids.newest, ids['self-reply'], ids['quote-blocker'], codec.newId(dates.newest + 40000)],
		localTimelineWithReplies: [ids['self-reply'], ids['reply-to-viewer'], ids['reply-muted'], ids['reply-suspended'], ids['reply-blocked-host'], ids['reply-muted-host']],
		[`localTimelineWithReplyTo:${users.viewer}`]: [ids['reply-to-viewer'], ids['self-reply']],
		localTimelineWithFiles: [ids['quote-file']],
	});
	for (const enableFanoutTimelineDbFallback of [false, true]) {
		await settings({ enableFanoutTimelineDbFallback });
		for (const input of [{}, { limit: 2 }, { limit: 10, allowPartial: true }, { withReplies: true }, { withFiles: true },
			{ sinceId: ids.older }, { untilId: ids['reply-to-viewer'] }, { sinceId: ids.older, untilId: ids['self-reply'] }, { sinceDate: dates.older + 10 }]) {
			for (const authenticated of [false, true]) {
				await compare('local', input, authenticated);
			}
		}
	}
});

test('fanout applies direct reply, nested renote, channel and pure-renote filters', async () => {
	await settings({ enableFanoutTimeline: true, enableFanoutTimelineDbFallback: false, ugcVisibilityForVisitor: 'all' });
	await lists({ localTimeline: Object.entries(ids).filter(([key]) => !['remote', 'nonpublic', 'specified', 'channel', 'followers'].includes(key)).map(([, id]) => id) });
	const results = await compare('local', { limit: 100, withRenotes: false }, true);
	const shown = results.map(note => note.id);
	expect(shown).toEqual(expect.arrayContaining([ids['quote-cw'], ids['quote-file'], ids['quote-poll'], ids.other, ids['quote-reply-suspended']]));
	expect(shown).not.toContain(ids['quote-channel']);
	expect(shown).not.toContain(ids['quote-reply-muted']);
	expect(shown).not.toContain(ids.renote);
});

test('empty and broken Redis respect the fallback setting; GTL never reads fanout', async () => {
	await settings({ enableFanoutTimeline: true, enableFanoutTimelineDbFallback: false, ugcVisibilityForVisitor: 'all' });
	await lists();
	await compare('local', { limit: 2 }, true, []);
	await settings({ enableFanoutTimelineDbFallback: true });
	await compare('local', { limit: 2 }, true);
	await resources.timelinesRedis.set('list:localTimeline', 'wrong type');
	const source = createPublicTimelineSource(db(), resources.timelinesRedis, codec.newId, await resources.meta.fetch());
	await expect(source.local.handle({}, users.viewer)).rejects.toThrow();
	const failed = await request('local', {}, true);
	expect(failed.status).toBe(500);
	expect((await failed.json()).error.code).toBe('INTERNAL_ERROR');
	await compare('global', { limit: 2 }, true);
	await settings({ enableFanoutTimeline: false });
	await compare('local', { limit: 2 }, true);
});

test('role denial precedes LTL option conflict and inputs preserve endpoint-specific validation', async () => {
	const invalid = { withFiles: true, withReplies: true };
	await settings({ policies: { ltlAvailable: false, gtlAvailable: false } });
	for (const timeline of ['local', 'global'] as const) {
		const meta = await resources.meta.fetch();
		const source = createPublicTimelineSource(db(), resources.timelinesRedis, codec.newId, meta);
		const response = await request(timeline, invalid, false);
		expect(response.status).toBe(400);
		const { code, id, message } = (await response.json()).error;
		await expect(source[timeline].handle(invalid, null)).rejects.toMatchObject({ code, id, message });
	}
	await settings({ policies: { ltlAvailable: true, gtlAvailable: true } });
	const conflict = await request('local', invalid, false);
	expect((await conflict.json()).error.code).toBe('BOTH_WITH_REPLIES_AND_WITH_FILES');
	expect((await request('local', { allowPartial: 'true' }, false)).status).toBe(400);
	await compare('global', { ...invalid, allowPartial: 'true' }, false);
	const invalidCredential = await app.request('/api/notes/local-timeline', { method: 'POST', body: JSON.stringify({ i: 'not-the-token' }) });
	expect((await invalidCredential.json()).error.code).toBe('AUTHENTICATION_FAILED');
});

test('LTL DB and partial fallback ignore expired channel mutes while fanout retains them until cleanup', async () => {
	const clock = Date.now();
	const mutedNotes: string[] = [];
	for (const [key, expiresAt] of [
		['expired', new Date(clock - 86400000)], ['active', new Date(clock + 86400000)], ['permanent', null],
	] as const) {
		const channelId = id();
		await db().getRepository(MiChannel).insert({ id: channelId, userId: users.owner, name: key });
		await db().getRepository(MiChannelMuting).insert({ id: id(), userId: users.viewer, channelId, expiresAt });
		await note(`channel-${key}`, 'owner', { channelId });
		await note(`quote-${key}`, 'owner', { renoteId: ids[`channel-${key}`] });
		mutedNotes.push(ids[`quote-${key}`]);
	}
	await note('unmuted-quote', 'owner', { renoteId: ids.older });
	await resources.channelMuting.cache.refresh(users.viewer);

	await settings({ enableFanoutTimeline: false });
	await compare('local', { limit: 2 }, true, [ids['unmuted-quote'], ids['quote-expired']]);

	await settings({ enableFanoutTimeline: true, enableFanoutTimelineDbFallback: true });
	await lists({ localTimeline: [ids['unmuted-quote']] });
	await compare('local', { limit: 2 }, true, [ids['unmuted-quote'], ids['quote-expired']]);

	await settings({ enableFanoutTimelineDbFallback: false });
	await lists({ localTimeline: [ids['unmuted-quote'], ...mutedNotes] });
	await compare('local', { limit: 10 }, true, [ids['unmuted-quote']]);
});

test('a full page keeps 100 independent reply and renote pairs', async () => {
	const rows = db().getRepository(MiNote);
	const timestamp = at + 86400000;
	const fixture = Array.from({ length: 100 }, (_, i) => ({
		id: codec.newId(timestamp + 3 * i),
		replyId: codec.newId(timestamp + 3 * i + 1),
		renoteId: codec.newId(timestamp + 3 * i + 2),
	}));
	await rows.insert(fixture.flatMap(({ replyId, renoteId }) => [
		{ id: replyId, userId: users.owner, visibility: 'home', text: 'reply target' },
		{ id: renoteId, userId: users.owner, visibility: 'home', text: 'renote target' },
	]));
	await rows.insert(fixture.map(row => ({
		...row, userId: users.owner, replyUserId: users.owner, renoteUserId: users.owner, visibility: 'public', text: 'reply and renote',
	})));
	const expected = [...fixture].reverse();
	const ids = expected.map(row => row.id);
	const page = { sinceId: codec.newId(timestamp - 1), untilId: codec.newId(timestamp + 300), limit: 100 };

	await settings({ enableFanoutTimeline: false });
	for (const kind of ['local', 'global'] as const) {
		const packed = await compare(kind, page, true, ids);
		expect(packed.map(({ id, reply, renote }) => ({ id, replyId: reply?.id, renoteId: renote?.id }))).toEqual(expected);
	}

	await settings({ enableFanoutTimeline: true, enableFanoutTimelineDbFallback: false });
	await lists({ localTimeline: ids });
	const packed = await compare('local', { limit: 100 }, true, ids);
	expect(packed.map(({ id, reply, renote }) => ({ id, replyId: reply?.id, renoteId: renote?.id }))).toEqual(expected);
});
