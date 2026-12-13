/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiAccessToken, MiAntenna, MiBlocking, MiChannel, MiChannelMuting, MiFollowing, MiMeta, MiMuting, MiNote, MiNoteReaction, MiRenoteMuting, MiUser, MiUserProfile } from 'backend-upstream/entities';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { openInternalEvents } from '../../src/platform/internal-events.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createAntennaReadSource } from '../helpers/antenna-read-source.js';
import { createTestDatabase } from '../helpers/database.js';
import { createTestLogger } from '../helpers/logger.js';
import type { Server } from 'node:http';
import type { InternalEvent } from '../../src/platform/internal-events.js';

const ids = createIdCodec('aidx');
const epoch = Date.UTC(2026, 4, 1);
const newId = () => ids.newId(epoch);
const actors = {
	owner: newId(), writer: newId(), stranger: newId(), muted: newId(), blocker: newId(), suspended: newId(),
	blockedHost: newId(), mutedHost: newId(),
};
type Actor = keyof typeof actors;
const tokenFor = (actor: Actor) => `antenna-${actors[actor].slice(-8)}`;
const antennaId = newId();
const otherAntenna = newId();
const deletedAntenna = newId();
const missingNote = ids.newId(epoch + 9999999);
const mutedChannel = newId();
const expiredChannel = newId();
const sensitiveChannel = newId();
const readToken = 'antenna-read-token';
const writeToken = 'antenna-write-token';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let app: ReturnType<typeof createBackendHttpApp>;
let unobserve: Awaited<ReturnType<typeof openInternalEvents>>;
let next: Server;
let source: Server;
const events: InternalEvent[] = [];
const sourceEvents: InternalEvent[] = [];
const db = () => resources.dataSource.manager;
const antennas = () => db().getRepository(MiAntenna);
const notes = () => db().getRepository(MiNote);
const noteIds = new Map<string, string>();
const times = new Map<string, number>();
const rowId = (name: string) => noteIds.get(name)!;
const key = (id = antennaId) => `list:antennaTimeline:${id}`;
const lastUsedAt = new Date(epoch);
const timeline = () => resources.timelinesRedis.lrange(key(), 0, -1);

async function addNote(name: string, author: Actor, extra: Partial<MiNote> = {}) {
	const time = epoch + 60000 * (1 + noteIds.size);
	const id = ids.newId(time);
	noteIds.set(name, id);
	times.set(name, time);
	const user = await db().getRepository(MiUser).findOneByOrFail({ id: actors[author] });
	const reply = extra.replyId ? await notes().findOneByOrFail({ id: extra.replyId }) : null;
	const renote = extra.renoteId ? await notes().findOneByOrFail({ id: extra.renoteId }) : null;
	await notes().insert({
		id, userId: user.id, userHost: user.host, visibility: 'public', text: name,
		replyUserId: reply?.userId, replyUserHost: reply?.userHost,
		renoteUserId: renote?.userId, renoteUserHost: renote?.userHost, renoteChannelId: renote?.channelId,
		...extra,
	});
}

async function setCandidates(values: string[]) {
	await resources.timelinesRedis.del(key());
	if (values.length > 0) {
		await resources.timelinesRedis.rpush(key(), ...values);
	}
}

type Operation = 'notes' | 'remove-note';

async function request(server: Server, operation: Operation, input: object, token: string | null = tokenFor('owner')) {
	const { port } = server.address() as { port: number };
	const response = await fetch(`http://127.0.0.1:${port}/api/antennas/${operation}`, {
		method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ i: token, ...input }),
	});
	return { status: response.status, body: response.status === 204 ? undefined : await response.json() };
}

type NoteView = {
	id: string; text: string | null; visibility: string; visibleUserIds?: string[]; isHidden?: boolean; userId: string;
	renoteId: string | null; replyId: string | null; renote?: NoteView | null; reply?: NoteView | null;
	channelId?: string; reactionCount: number; reactions: Record<string, number>; myReaction?: string;
};

function project(note: NoteView): unknown {
	const { id, text, visibility, visibleUserIds, isHidden, userId, renoteId, replyId, channelId, reactionCount, reactions, myReaction, reply, renote } = note;
	return { id, text, visibility, visibleUserIds, isHidden, userId, renoteId, replyId, channelId, reactionCount, reactions, myReaction,
										reply: reply ? project(reply) : reply, renote: renote ? project(renote) : renote };
}

async function compareNotes(input: object, expected: string[]) {
	const upstream = await request(source, 'notes', { antennaId, ...input });
	const actual = await request(next, 'notes', { antennaId, ...input });
	expect(upstream.status, JSON.stringify(upstream.body)).toBe(200);
	expect(actual.status, JSON.stringify(actual.body)).toBe(200);
	expect(actual.body.map(project)).toEqual(upstream.body.map(project));
	expect(actual.body.map(({ id }: NoteView) => id)).toEqual(expected.map(rowId));
	await drainHttpAppWork(app);
}

async function flushEvents() {
	// The barrier crosses the same Redis publisher and subscriber as the antenna notifications.
	const barrier = newId();
	await resources.publishInternalEvent('antennaReadTestBarrier', { id: barrier });
	await expect.poll(() => events.some(event => event.body.id === barrier)).toBe(true);
}

beforeAll(async () => {
	database = await createTestDatabase();
	database.config.url = `http://${database.config.redis.prefix}.test`;
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createTestLogger('antenna-read', () => {}));
	const initial = await resources.meta.fetch();
	await db().getRepository(MiMeta).update(initial.id, { blockedHosts: ['blocked.test'], enableReactionsBuffering: false });
	const meta = await resources.meta.fetch(true);

	const remoteHosts: Partial<Record<Actor, string>> = { blockedHost: 'sub.blocked.test', mutedHost: 'muted.test' };
	for (const actor of Object.keys(actors) as Actor[]) {
		await db().getRepository(MiUser).insert({
			id: actors[actor], username: actor, usernameLower: actor.toLowerCase(), token: tokenFor(actor),
			isSuspended: actor === 'suspended', host: remoteHosts[actor] ?? null,
		});
		await db().getRepository(MiUserProfile).insert({ userId: actors[actor], mutedInstances: actor === 'owner' ? ['muted.test'] : [] });
	}
	await db().getRepository(MiAccessToken).insert([
		{ id: newId(), userId: actors.owner, token: readToken, hash: readToken, permission: ['read:account'] },
		{ id: newId(), userId: actors.owner, token: writeToken, hash: writeToken, permission: ['write:account'] },
	]);
	await db().getRepository(MiFollowing).insert({ id: newId(), followerId: actors.owner, followeeId: actors.writer });
	await db().getRepository(MiBlocking).insert({ id: newId(), blockerId: actors.blocker, blockeeId: actors.owner });
	await db().getRepository(MiMuting).insert({ id: newId(), muterId: actors.owner, muteeId: actors.muted });
	await db().getRepository(MiRenoteMuting).insert({ id: newId(), muterId: actors.owner, muteeId: actors.writer });
	await db().getRepository(MiChannel).insert([
		{ id: mutedChannel, userId: actors.writer, name: 'Muted' },
		{ id: expiredChannel, userId: actors.writer, name: 'Expired mute' },
		{ id: sensitiveChannel, userId: actors.writer, name: 'Sensitive', isSensitive: true },
	]);
	await db().getRepository(MiChannelMuting).insert([
		{ id: newId(), userId: actors.owner, channelId: mutedChannel },
		{ id: newId(), userId: actors.owner, channelId: expiredChannel, expiresAt: lastUsedAt },
	]);
	await antennas().insert([
		{ id: antennaId, userId: actors.owner, name: 'Owned', src: 'all', withFile: false, lastUsedAt, excludeNotesInSensitiveChannel: true },
		{ id: otherAntenna, userId: actors.stranger, name: 'Other', src: 'all', withFile: false, lastUsedAt },
		{ id: deletedAntenna, userId: actors.owner, name: 'Deleted', src: 'all', withFile: false, lastUsedAt },
	]);
	await antennas().delete(deletedAntenna);
	await resources.timelinesRedis.rpush(key(deletedAntenna), missingNote);

	await addNote('first', 'writer', { reactions: { '👍': 1 }, reactionAndUserPairCache: [`${actors.owner}/👍`] });
	await db().getRepository(MiNoteReaction).insert({ id: newId(), userId: actors.owner, noteId: rowId('first'), reaction: '👍' });
	await addNote('home', 'writer', { visibility: 'home' });
	await addNote('followers', 'writer', { visibility: 'followers' });
	await addNote('own', 'owner', { visibility: 'specified' });
	await addNote('private', 'writer', { visibility: 'specified' });
	await addNote('specified', 'writer', { visibility: 'specified', visibleUserIds: [actors.owner] });
	await addNote('mentioned', 'writer', { visibility: 'specified', mentions: [actors.owner] });
	await addNote('followers-stranger', 'stranger', { visibility: 'followers' });
	await addNote('followers-reply', 'stranger', { visibility: 'followers', replyId: rowId('own') });
	await addNote('muted-channel', 'writer', { channelId: mutedChannel });
	await addNote('quote-muted-channel', 'writer', { renoteId: rowId('muted-channel') });
	await addNote('expired-channel', 'writer', { channelId: expiredChannel });
	await addNote('sensitive-channel', 'writer', { channelId: sensitiveChannel });
	await addNote('renote', 'writer', { renoteId: rowId('first'), text: null });
	for (const actor of ['blockedHost', 'mutedHost', 'muted', 'blocker', 'suspended'] as const) {
		await addNote(actor, actor);
		await addNote(`quote-${actor}`, 'writer', { renoteId: rowId(actor) });
	}
	await addNote('nested-muted', 'writer', { renoteId: rowId('quote-muted') });

	unobserve = await openInternalEvents({ subscriberConfig: database.config.redisForPubsub, url: database.config.url, onError(error) {
		throw error;
	} });
	unobserve.register({ onInternal(event) {
		events.push(event);
	} });
	app = createBackendHttpApp(resources, database.config);
	next = await listenHttp(app, { port: 0 });
	source = await listenHttp(createAntennaReadSource(db(), ids, meta, resources.reactionsRedis, resources.timelinesRedis, (type, body) => {
		sourceEvents.push({ type, body: { ...body } });
	}), { port: 0 });
});

afterAll(async () => {
	await Promise.all([next, source].filter(Boolean).map(server => closeHttp(server)));
	if (app) {
		await drainHttpAppWork(app);
	}
	await unobserve?.close();
	await resources?.close();
	await database?.close();
});

test('compares SQL visibility, channel mute dates, suspension, host mute/block, nested filters and packed notes', async () => {
	await setCandidates([missingNote, ...noteIds.values()]);
	await compareNotes({ limit: 100 }, [
		'renote', 'sensitive-channel', 'expired-channel', 'followers-reply', 'mentioned', 'specified', 'own', 'followers', 'home', 'first',
	]);
});

test('compares candidate limit before missing, inaccessible and duplicate rows with no refill', async () => {
	const first = rowId('first');
	await setCandidates([first, missingNote, rowId('private'), first]);
	await compareNotes({ limit: 2 }, []);
	await compareNotes({ limit: 4 }, ['first']);
});

test('compares exclusive mixed cursor bounds and sorts before the limit', async () => {
	await setCandidates(['followers', 'first', 'home', 'own', 'specified'].map(rowId));
	await compareNotes({ sinceId: rowId('first'), limit: 2 }, ['home', 'followers']);
	await compareNotes({ untilId: rowId('own'), limit: 2 }, ['followers', 'home']);
	await compareNotes({ sinceId: rowId('home'), untilId: rowId('specified') }, ['own', 'followers']);
	await compareNotes({ sinceId: rowId('first'), untilDate: times.get('own')! - 1 }, ['followers', 'home']);
	await compareNotes({ sinceDate: times.get('home')! + 1, sinceId: rowId('first'), untilId: rowId('own') }, ['followers', 'home']);
	await compareNotes({ sinceDate: times.get('first')! + 1, untilDate: 0 }, ['home', 'followers', 'own', 'specified']);
});

test('owner miss and deleted antennas expose the same error and leave Redis lists intact', async () => {
	for (const target of [otherAntenna, deletedAntenna, newId()]) {
		for (const operation of ['notes', 'remove-note'] as const) {
			const input = { antennaId: target, noteId: rowId('first') };
			const upstream = await request(source, operation, input);
			expect(await request(next, operation, input)).toEqual(upstream);
			expect(upstream).toMatchObject({ status: 400, body: { error: { code: 'NO_SUCH_ANTENNA', id: '850926e0-fd3b-49b6-b69a-b28a5dbd82fe' } } });
		}
	}
	expect(await resources.timelinesRedis.lrange(key(deletedAntenna), 0, -1)).toEqual([missingNote]);
});

test('compares the first Redis occurrence removal, absent candidate, empty list and preserved Note rows', async () => {
	const first = rowId('first');
	const seeded = [first, missingNote, rowId('home'), first];
	const original = await notes().count();
	for (const server of [source, next]) {
		await antennas().update(antennaId, { isActive: false, lastUsedAt });
		await setCandidates(seeded);
		const remove = (noteId: string) => request(server, 'remove-note', { antennaId, noteId });
		expect(await remove(first)).toEqual({ status: 204, body: undefined });
		expect(await timeline()).toEqual(seeded.slice(1));
		expect(await remove(missingNote)).toEqual({ status: 204, body: undefined });
		expect(await timeline()).toEqual([rowId('home'), first]);
		expect(await remove(missingNote)).toEqual({ status: 204, body: undefined });
		await setCandidates([]);
		expect(await remove(first)).toEqual({ status: 204, body: undefined });
		expect(await timeline()).toEqual([]);
		expect(await antennas().findOneByOrFail({ id: antennaId })).toMatchObject({ lastUsedAt, isActive: false });
		expect(await notes().count()).toBe(original);
	}
});

test('matches empty-cache activity update and publishes only on reactivation', async () => {
	await setCandidates([]);
	sourceEvents.length = 0;
	await flushEvents();
	events.length = 0;
	for (const server of [source, next]) {
		await antennas().update(antennaId, { isActive: false, lastUsedAt });
		const before = Date.now();
		for (let index = 0; index < 2; index++) {
			expect(await request(server, 'notes', { antennaId })).toEqual({ status: 200, body: [] });
			await drainHttpAppWork(app);
		}
		const row = await antennas().findOneByOrFail({ id: antennaId });
		expect(row.isActive).toBe(true);
		expect(row.lastUsedAt.getTime()).toBeGreaterThanOrEqual(before);
	}
	await flushEvents();
	const changes = (observed: InternalEvent[]) => observed.filter(event => event.type === 'antennaUpdated');
	expect(changes(sourceEvents)).toHaveLength(1);
	expect(changes(events)).toHaveLength(1);
	const shape = ({ body: { lastUsedAt: _lastUsedAt, ...body } }: InternalEvent) => body;
	expect(shape(changes(events)[0])).toEqual(shape(changes(sourceEvents)[0]));
});

test('WRONGTYPE is an HTTP failure for both operations, while reads still start the activity write', async () => {
	await resources.timelinesRedis.del(key());
	await resources.timelinesRedis.set(key(), 'bad-key-type');
	try {
		for (const server of [source, next]) {
			await antennas().update(antennaId, { isActive: false, lastUsedAt });
			for (const operation of ['remove-note', 'notes'] as const) {
				const result = await request(server, operation, { antennaId, noteId: rowId('first') });
				expect(result).toMatchObject({ status: 500, body: { error: { code: 'INTERNAL_ERROR' } } });
				await drainHttpAppWork(app);
				expect((await antennas().findOneByOrFail({ id: antennaId })).isActive).toBe(operation === 'notes');
				expect(await resources.timelinesRedis.get(key())).toBe('bad-key-type');
			}
		}
	} finally {
		await resources.timelinesRedis.del(key());
	}
});

test('normal HTTP enforces the separate account scopes and validates parameters before lookup', async () => {
	for (const [operation, matching, wrong] of [['notes', readToken, writeToken], ['remove-note', writeToken, readToken]] as const) {
		const params = { antennaId, noteId: rowId('first') };
		expect(await request(next, operation, params, null)).toMatchObject({ body: { error: { code: 'CREDENTIAL_REQUIRED' } } });
		expect(await request(next, operation, params, wrong)).toMatchObject({ body: { error: { code: 'PERMISSION_DENIED' } } });
		expect((await request(next, operation, params, matching)).status).toBe(operation === 'notes' ? 200 : 204);
		expect(await request(next, operation, { antennaId: '{}' }, matching)).toMatchObject({ status: 400, body: { error: { code: 'INVALID_PARAM' } } });
		expect(await request(next, operation, params, tokenFor('suspended'))).toMatchObject({ body: { error: { code: 'YOUR_ACCOUNT_SUSPENDED' } } });
	}
	await drainHttpAppWork(app);
	await db().getRepository(MiUser).update(actors.owner, { movedToUri: 'https://destination.test/user' });
	try {
		for (const server of [source, next]) {
			expect((await request(server, 'notes', { antennaId })).status).toBe(200);
			expect(await request(server, 'remove-note', { antennaId, noteId: rowId('first') })).toMatchObject({ status: 403, body: { error: { code: 'YOUR_ACCOUNT_MOVED' } } });
		}
	} finally {
		await drainHttpAppWork(app);
		await db().getRepository(MiUser).update(actors.owner, { movedToUri: null });
	}
});

test('commits reactivation once with current settings when concurrent reads overlap a settings write', async () => {
	await antennas().update(antennaId, { isActive: false, lastUsedAt });
	await flushEvents();
	events.length = 0;
	const before = Date.now();
	await db().transaction(async manager => {
		await manager.getRepository(MiAntenna).update(antennaId, { name: 'Concurrent settings', keywords: [['current']] });
		const replies = await Promise.all([request(next, 'notes', { antennaId }), request(next, 'notes', { antennaId })]);
		expect(replies).toEqual([{ status: 200, body: [] }, { status: 200, body: [] }]);
		await flushEvents();
		expect(events.some(event => event.type === 'antennaUpdated')).toBe(false);
	});
	await drainHttpAppWork(app);
	await flushEvents();
	const current = await antennas().findOneByOrFail({ id: antennaId });
	expect(current).toMatchObject({ isActive: true, name: 'Concurrent settings', keywords: [['current']] });
	const changes = events.filter(event => event.type === 'antennaUpdated');
	expect(changes).toHaveLength(1);
	expect(changes[0].body).toMatchObject({ id: antennaId, isActive: true, name: current.name, keywords: current.keywords });
	const publishedTime = new Date(changes[0].body.lastUsedAt as string).getTime();
	expect(publishedTime).toBeGreaterThanOrEqual(before);
	expect(publishedTime).toBeLessThanOrEqual(current.lastUsedAt.getTime());
});

test('an activity-write rejection leaves the accepted read and suppresses publication', async () => {
	await antennas().update(antennaId, { isActive: false, lastUsedAt });
	await flushEvents();
	events.length = 0;
	await db().query('ALTER TABLE antenna ADD CONSTRAINT antenna_read_test_activated CHECK (NOT "isActive") NOT VALID');
	try {
		expect(await request(next, 'notes', { antennaId })).toEqual({ status: 200, body: [] });
		await drainHttpAppWork(app);
		await flushEvents();
		expect(events.some(event => event.type === 'antennaUpdated')).toBe(false);
		expect(await antennas().findOneByOrFail({ id: antennaId })).toMatchObject({ isActive: false, lastUsedAt });
	} finally {
		await db().query('ALTER TABLE antenna DROP CONSTRAINT antenna_read_test_activated');
	}
});

test('the existing antenna producer receives the reactivation and delivers a later Note', async () => {
	const inactive = newId();
	await antennas().insert({ id: inactive, userId: actors.owner, name: 'Reactivation', src: 'all', withFile: false,
		keywords: [['activation-probe']], isActive: false, lastUsedAt });
	expect((await resources.noteAntennas.definitions()).some(row => row.id === inactive)).toBe(false);
	expect(await request(next, 'notes', { antennaId: inactive })).toEqual({ status: 200, body: [] });
	await drainHttpAppWork(app);
	await expect.poll(async () => (await resources.noteAntennas.definitions()).find(row => row.id === inactive)?.isActive).toBe(true);

	const { port } = next.address() as { port: number };
	const created = await fetch(`http://127.0.0.1:${port}/api/notes/create`, {
		method: 'POST', headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ i: tokenFor('writer'), text: 'activation-probe', localOnly: true }),
	});
	expect(created.status, await created.clone().text()).toBe(200);
	const { createdNote } = await created.json();
	await resources.notePostSave.idle();
	expect(await resources.timelinesRedis.lrange(key(inactive), 0, -1)).toEqual([createdNote.id]);
});

test('a Date cursor shares the AIDX sequence of a Note created in the same millisecond', async () => {
	const boundaryAntenna = newId();
	await antennas().insert({
		id: boundaryAntenna, userId: actors.owner, name: 'Date boundary', src: 'all', withFile: false, lastUsedAt,
	});
	const { port } = next.address() as { port: number };
	const created = await fetch(`http://127.0.0.1:${port}/api/notes/create`, {
		method: 'POST', headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ i: tokenFor('writer'), text: 'same-millisecond-cursor', localOnly: true }),
	});
	expect(created.status, await created.clone().text()).toBe(200);
	const { createdNote } = await created.json();
	await resources.notePostSave.idle();

	const newestSameMillisecond = `${createdNote.id.slice(0, -4)}zzzz`;
	await notes().insert({ id: newestSameMillisecond, userId: actors.writer, visibility: 'public', text: 'Same-millisecond upper bound' });
	await resources.timelinesRedis.rpush(key(boundaryAntenna), createdNote.id, newestSameMillisecond);
	const date = ids.createdAtFromId(createdNote.id);
	expect(new Date(date).toISOString()).toBe(createdNote.createdAt);
	const until = await request(next, 'notes', { antennaId: boundaryAntenna, untilDate: date });
	const since = await request(next, 'notes', { antennaId: boundaryAntenna, sinceDate: date });
	expect(until).toMatchObject({ status: 200, body: [{ id: createdNote.id }] });
	expect(since).toMatchObject({ status: 200, body: [{ id: newestSameMillisecond }] });
});

test('an unrepresentable ULID cursor fails before looking up a missing antenna', async () => {
	const config = { ...database.config, id: 'ulid' as const };
	const ulidApp = createBackendHttpApp(resources, config);
	const pinned = createAntennaReadSource(db(), createIdCodec('ulid'), await resources.meta.fetch(), resources.reactionsRedis, resources.timelinesRedis, () => {});
	for (const server of [pinned, ulidApp]) {
		const call = (params: object) => server.request('/api/antennas/notes', {
			method: 'POST', headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ i: tokenFor('owner'), antennaId: deletedAntenna, sinceDate: -1, ...params }),
		});
		const invalidDate = await call({});
		expect(invalidDate.status).toBe(500);
		expect(await invalidDate.json()).toMatchObject({ error: { code: 'INTERNAL_ERROR' } });

		const withId = await call({ sinceId: newId() });
		expect(withId.status).toBe(400);
		expect(await withId.json()).toMatchObject({ error: { code: 'NO_SUCH_ANTENNA' } });
	}
});

test('a rejected activity commit rolls back reactivation and suppresses publication', async () => {
	await antennas().update(antennaId, { isActive: false, lastUsedAt });
	await flushEvents();
	events.length = 0;
	await db().query(`CREATE FUNCTION antenna_read_test_reject_commit() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN
			RAISE EXCEPTION 'antenna activity commit rejected';
		END;
	$$`);
	try {
		await db().query(`CREATE CONSTRAINT TRIGGER antenna_read_test_commit AFTER UPDATE ON antenna
			DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
			WHEN (NEW."isActive" AND NOT OLD."isActive")
			EXECUTE FUNCTION antenna_read_test_reject_commit()`);
		try {
			expect(await request(next, 'notes', { antennaId })).toEqual({ status: 200, body: [] });
			await drainHttpAppWork(app);
			await flushEvents();
			expect(events.some(event => event.type === 'antennaUpdated')).toBe(false);
			expect(await antennas().findOneByOrFail({ id: antennaId })).toMatchObject({ isActive: false, lastUsedAt });
		} finally {
			await db().query('DROP TRIGGER antenna_read_test_commit ON antenna');
		}
	} finally {
		await db().query('DROP FUNCTION antenna_read_test_reject_commit()');
	}
});
