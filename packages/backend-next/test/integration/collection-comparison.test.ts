/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { MiChannel, MiClip, MiMeta, MiUser, MiUserProfile, MiNote, MiChannelMuting } from 'backend-upstream/entities';
import { WebSocket } from 'ws';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { openPostingWebSocket } from '../../src/composition/posting-websocket.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createTestLogger } from '../helpers/logger.js';
import { closeHttp, listenHttp, registerHttpDrain } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import corpus from '../../../../docs/superpowers/compatibility/stream/collections/source-cases.json' with { type: 'json' };
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Awaited<ReturnType<typeof listenHttp>>;
let origin: string;
const token = (id: string) => id.padEnd(16, '0');
const sockets: WebSocket[] = [];
const wait = (assertion: () => unknown) => vi.waitFor(assertion, { timeout: 5000, interval: 10 });
beforeAll(async () => {
	database = await createTestDatabase();
	database.config.redisForPubsub = { ...database.config.redisForPubsub, port: Number(process.env.BACKEND_NEXT_TEST_PUBSUB_REDIS_PORT ?? 56380) };
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createTestLogger('collection-comparison', () => { }));
	await resources.dataSource.getRepository(MiMeta).insert({ id: 'singleton', ugcVisibilityForVisitor: 'all' });
	await resources.dataSource.getRepository(MiUser).insert(['owner', 'viewer', 'author'].map(id => ({ id, username: id, usernameLower: id, token: token(id) })));
	await resources.dataSource.getRepository(MiUserProfile).insert(['owner', 'viewer', 'author'].map(userId => ({ userId })));
	await resources.dataSource.getRepository(MiChannel).insert([{ id: 'channel', name: 'channel', userId: 'owner' }, { id: 'other', name: 'other', userId: 'owner', allowRenoteToExternal: true }]);
	app = createBackendHttpApp(resources, database.config);
	server = await listenHttp(app, { port: 0 });
	origin = `http://127.0.0.1:${(server.address() as {
		port: number;
	}).port}`;
	const streaming = await openPostingWebSocket(server, resources, database.config, error => {
		throw error;
	});
	registerHttpDrain(server, streaming.close);
});
afterAll(async () => {
	for (const ws of sockets) {
		ws.terminate();
	}
	if (server) {
		await closeHttp(server);
	}
	if (app) {
		await drainHttpAppWork(app);
	}
	await resources?.close();
	await database?.close();
});

async function call(path: string, input: object, actor = 'owner') {
	const response = await fetch(`${origin}/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ i: token(actor), ...input }) });
	const body = response.status === 204 ? undefined : await response.json();
	expect(response.status, JSON.stringify(body)).toBe(path.endsWith('/delete') || path === 'mute/create' || path.startsWith('channels/mute/') ? 204 : 200);
	await resources.notePostSave.idle();
	await resources.notePostDelete.idle();
	await resources.channelMuting.idle();
	return body;
}

async function client(actor: string | null) {
	const ws = new WebSocket(`${origin.replace('http:', 'ws:')}/streaming${actor ? `?i=${token(actor)}` : ''}`);
	sockets.push(ws);
	const messages: any[] = [];
	ws.on('message', data => messages.push(JSON.parse(data.toString())));
	await new Promise<void>((resolve, reject) => {
		ws.once('open', resolve);
		ws.once('error', reject);
	});
	let fences = 0;
	const send = (type: string, body: object) => ws.send(JSON.stringify({ type, body }));
	const subscribe = async (id: string, channel: string, params: object) => {
		const acknowledgments = () => messages.filter(message => message.type === 'connected' && message.body.id === id).length;
		const previous = acknowledgments();
		send('connect', { id, channel, params, pong: true });
		await wait(() => expect(acknowledgments()).toBe(previous + 1));
	};
	return {
		ws, messages, send, subscribe,
		events: (id: string) => messages.filter(m => m.type === 'channel' && m.body.id === id).map(m => m.body),
		async fence() {
			const id = `fence${++fences}`;
			await subscribe(id, 'channel', { channelId: 'fence' });
			send('disconnect', { id });
		},
	};
}

let barrierSequence = 0;

async function publicationsDone(...observers: Awaited<ReturnType<typeof client>>[]) {
	const id = `comparison-${++barrierSequence}`;
	await resources.postingStream.broadcast('collectionBarrier', { id });
	for (const observer of observers) {
		await wait(() => expect(observer.messages).toContainEqual({ type: 'collectionBarrier', body: { id } }));
	}
}

test('HTTP channel mutes are overridden only for the directly viewed channel', async () => {
	for (const channelId of ['channel', 'other']) {
		await call('channels/mute/create', { channelId }, 'viewer');
	}
	expect(await resources.dataSource.getRepository(MiChannelMuting).countBy({ userId: 'viewer' })).toBe(2);
	const viewer = await client('viewer');
	const guest = await client(null);
	await viewer.subscribe('direct', 'channel', { channelId: 'channel' });
	await viewer.subscribe('other', 'channel', { channelId: 'other' });
	await viewer.subscribe('absent', 'channel', { channelId: 'absent' });
	await guest.subscribe('direct', 'channel', { channelId: 'channel' });
	const direct = (await call('notes/create', { text: 'direct muted channel', channelId: 'channel' }, 'author')).createdNote;
	const external = (await call('notes/create', { text: 'other muted channel', channelId: 'other' }, 'author')).createdNote;
	const hiddenRenote = (await call('notes/create', { renoteId: external.id, channelId: 'channel' }, 'author')).createdNote;
	const hiddenQuote = (await call('notes/create', { text: 'quote external', renoteId: external.id, channelId: 'channel' }, 'author')).createdNote;
	const visibleRenote = (await call('notes/create', { renoteId: direct.id, channelId: 'channel' }, 'author')).createdNote;
	await publicationsDone(viewer, guest);
	expect(viewer.events('direct').map(event => event.body.id)).toEqual([direct.id, visibleRenote.id]);
	expect(viewer.events('other').map(event => event.body.id)).toEqual([external.id]);
	expect(viewer.events('absent')).toEqual([]);
	expect(guest.events('direct').map(event => event.body.id)).toEqual([direct.id, hiddenRenote.id, hiddenQuote.id, visibleRenote.id]);
	// These are the source cases exercised through saved mute rows and normal HTTP posts.
	expect(corpus.observations.find(row => row.id === 'own-muted-channel')!.sent).toHaveLength(1);
	expect(corpus.observations.find(row => row.id === 'renote-other-muted-channel')!.sent).toEqual([]);
});

test('HTTP clip deletion rejects subsequent subscriptions and same-ID replacement releases the old target', async () => {
	const first = await call('clips/create', { name: 'first', isPublic: true });
	const second = await call('clips/create', { name: 'second', isPublic: true });
	const guest = await client(null);
	await guest.subscribe('clip', 'clip', { clipId: first.id });
	await guest.subscribe('clip', 'clip', { clipId: second.id });
	await call('clips/update', { clipId: first.id, name: 'old target' });
	await call('clips/update', { clipId: second.id, name: 'current target' });
	await publicationsDone(guest);
	expect(guest.events('clip')).toEqual([{ id: 'clip', type: 'updated', body: null }]);
	await call('clips/delete', { clipId: second.id });
	await publicationsDone(guest);
	expect(guest.events('clip')).toEqual([{ id: 'clip', type: 'updated', body: null }, { id: 'clip', type: 'deleted', body: null }]);
	expect(await resources.dataSource.getRepository(MiClip).existsBy({ id: second.id })).toBe(false);
	for (const actor of ['owner', null]) {
		const observer = await client(actor);
		observer.send('connect', { id: 'deleted', channel: 'clip', params: { clipId: second.id }, pong: true });
		await observer.fence();
		expect(observer.messages).not.toContainEqual({ type: 'connected', body: { id: 'deleted' } });
	}
	guest.send('disconnect', { id: 'clip' });
	await guest.fence();
	await call('clips/update', { clipId: first.id, name: 'after disconnect' });
	await publicationsDone(guest);
	expect(guest.events('clip')).toHaveLength(2);
});

test('real note deletion uses noteUpdated while channel replacement and disconnect stop old deliveries', async () => {
	const guest = await client(null);
	await guest.subscribe('target', 'channel', { channelId: 'channel' });
	const note = (await call('notes/create', { text: 'delete this', channelId: 'channel' }, 'author')).createdNote;
	await publicationsDone(guest);
	expect(guest.events('target').map(event => event.body.id)).toEqual([note.id]);
	guest.send('subNote', { id: note.id });
	await guest.fence();
	await call('notes/delete', { noteId: note.id }, 'author');
	await publicationsDone(guest);
	expect(await resources.dataSource.getRepository(MiNote).existsBy({ id: note.id })).toBe(false);
	expect(guest.messages).toContainEqual({ type: 'noteUpdated', body: { id: note.id, type: 'deleted', body: { deletedAt: expect.any(String) } } });
	expect(guest.events('target')).toHaveLength(1);
	await guest.subscribe('target', 'channel', { channelId: 'other' });
	await call('notes/create', { text: 'old target', channelId: 'channel' }, 'author');
	const current = (await call('notes/create', { text: 'new target', channelId: 'other' }, 'author')).createdNote;
	await publicationsDone(guest);
	expect(guest.events('target').map(event => event.body.id)).toEqual([note.id, current.id]);
	guest.send('disconnect', { id: 'target' });
	await guest.fence();
	await call('notes/create', { text: 'after disconnect', channelId: 'other' }, 'author');
	await publicationsDone(guest);
	expect(guest.events('target')).toHaveLength(2);
});
