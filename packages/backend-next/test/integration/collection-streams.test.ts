/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { MiChannel, MiClip, MiMeta, MiUser, MiUserProfile, MiNoteReaction } from 'backend-upstream/entities';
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
	resources = await connectResources(database.config, createTestLogger('collection-streams', () => { }));
	await resources.dataSource.getRepository(MiMeta).insert({ id: 'singleton', ugcVisibilityForVisitor: 'all' });
	await resources.dataSource.getRepository(MiUser).insert(['owner', 'viewer', 'author'].map(id => ({ id, username: id, usernameLower: id, token: token(id) })));
	await resources.dataSource.getRepository(MiUserProfile).insert(['owner', 'viewer', 'author'].map(userId => ({ userId })));
	await resources.dataSource.getRepository(MiClip).insert([{ id: 'private', name: 'private', userId: 'owner', isPublic: false }, { id: 'public', name: 'public', userId: 'owner', isPublic: true }]);
	await resources.dataSource.getRepository(MiChannel).insert([{ id: 'channel', name: 'channel', userId: 'owner' }, { id: 'other', name: 'other', userId: 'owner' }]);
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
	expect(response.status, JSON.stringify(body)).toBe(path.endsWith('/delete') || path === 'mute/create' ? 204 : 200);
	await resources.notePostSave.idle();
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
		send('connect', { id, channel, params, pong: true });
		await wait(() => expect(messages).toContainEqual({ type: 'connected', body: { id } }));
	};
	return { ws, messages, send, subscribe, events: (id: string) => messages.filter(m => m.type === 'channel' && m.body.id === id).map(m => m.body),
										async fence() {
											const id = `fence${++fences}`;
											await subscribe(id, 'channel', { channelId: 'fence' });
											send('disconnect', { id });
										},
	};
}

test('real clip management publishes null bodies with immediate/trailing updates and delete cancels the timer', async () => {
	const owner = await client('owner');
	const viewer = await client('viewer');
	const guest = await client(null);
	await owner.subscribe('clip', 'clip', { clipId: 'private' });
	for (const observer of [viewer, guest]) {
		observer.send('connect', { id: 'denied', channel: 'clip', params: { clipId: 'private' }, pong: true });
		observer.send('connect', { id: 'missing', channel: 'clip', params: { clipId: 'missing' }, pong: true });
		await observer.subscribe('public', 'clip', { clipId: 'public' });
		expect(observer.messages.filter(m => m.type === 'connected').map(m => m.body.id)).toEqual(['public']);
	}
	await call('clips/update', { clipId: 'private', name: 'first' });
	await wait(() => expect(owner.events('clip')).toHaveLength(1));
	await call('clips/update', { clipId: 'private', name: 'second' });
	expect(owner.events('clip')).toHaveLength(1);
	await wait(() => expect(owner.events('clip')).toHaveLength(2));
	const fixed = corpus.clips.find(row => row.id === 'private-owner')!.sent[0].body;
	expect(owner.events('clip')).toEqual([{ ...fixed, id: 'clip' }, { ...fixed, id: 'clip' }]);
	expect(viewer.events('denied')).toEqual([]);
	expect(guest.events('denied')).toEqual([]);
	await call('clips/update', { clipId: 'private' });
	await wait(() => expect(owner.events('clip')).toHaveLength(3));
	await call('clips/update', { clipId: 'private' });
	await call('clips/delete', { clipId: 'private' });
	await wait(() => expect(owner.events('clip')).toHaveLength(4));
	await new Promise(resolve => setTimeout(resolve, 3100));
	expect(owner.events('clip').map(event => ({ type: event.type, body: event.body }))).toEqual([
		{ type: 'updated', body: null }, { type: 'updated', body: null }, { type: 'updated', body: null }, { type: 'deleted', body: null },
	]);
	for (const observer of [viewer, guest]) {
		expect(observer.events('denied')).toEqual([]);
	}
	await call('clips/update', { clipId: 'public', isPublic: false });
	await wait(() => expect(guest.events('public')).toHaveLength(1));
	await wait(() => expect(viewer.events('public')).toHaveLength(1));
	guest.send('connect', { id: 'new-private', channel: 'clip', params: { clipId: 'public' }, pong: true });
	await guest.fence();
	expect(guest.messages).not.toContainEqual({ type: 'connected', body: { id: 'new-private' } });
	viewer.send('disconnect', { id: 'public' });
	await viewer.fence();
	await call('clips/delete', { clipId: 'public' });
	await wait(() => expect(guest.events('public')).toHaveLength(2));
	expect(viewer.events('public')).toHaveLength(1);
}, 15000);
test('real channel posts target their ID, filter muted authors, populate renote myReaction and stop after disconnect', async () => {
	const viewer = await client('viewer');
	const guest = await client(null);
	for (const observer of [viewer, guest]) {
		await observer.subscribe('ch', 'channel', { channelId: 'channel' });
	}
	await viewer.subscribe('other', 'channel', { channelId: 'other' });
	const first = (await call('notes/create', { text: 'text', channelId: 'channel' }, 'author')).createdNote;
	await wait(() => expect(viewer.events('ch')).toHaveLength(1));
	await wait(() => expect(guest.events('ch')).toHaveLength(1));
	const source = corpus.observations.find(row => row.id === 'match')!.sent[0]!.body as any;
	expect(viewer.events('ch')[0]).toMatchObject({ id: 'ch', type: source.type, body: { userId: source.body.userId, text: source.body.text, channelId: source.body.channelId } });
	expect(viewer.events('other')).toEqual([]);
	await call('notes/create', { text: 'other', channelId: 'other' }, 'author');
	await wait(() => expect(viewer.events('other')).toHaveLength(1));
	await resources.dataSource.getRepository(MiNoteReaction).insert({ id: 'reaction', noteId: first.id, userId: 'viewer', reaction: '❤' });
	await resources.dataSource.query('UPDATE note SET reactions=$1 WHERE id=$2', [{ '❤': 1 }, first.id]);
	await new Promise(resolve => setTimeout(resolve, 2050));
	const renote = (await call('notes/create', { renoteId: first.id, channelId: 'channel' }, 'author')).createdNote;
	await wait(() => expect(viewer.events('ch')).toHaveLength(2));
	expect(viewer.events('ch')[1].body.id).toBe(renote.id);
	expect(viewer.events('ch')[1].body.renote.myReaction).toBe('❤');
	await wait(() => expect(guest.events('ch')).toHaveLength(2));
	expect(guest.events('ch')[1].body.renote.myReaction).toBeUndefined();
	await call('mute/create', { userId: 'author' }, 'viewer');
	const muted = await client('viewer');
	await muted.subscribe('muted', 'channel', { channelId: 'channel' });
	viewer.send('disconnect', { id: 'ch' });
	await viewer.fence();
	await call('notes/create', { text: 'after disconnect', channelId: 'channel' }, 'author');
	await wait(() => expect(guest.events('ch')).toHaveLength(3));
	expect(viewer.events('ch')).toHaveLength(2);
	expect(muted.events('muted')).toEqual([]);
}, 15000);

test('the initial clip privacy gate selects the primary after a public-to-private update', async () => {
	await resources.dataSource.getRepository(MiClip).insert({ id: 'privacy-gate', name: 'gate', userId: 'owner', isPublic: true });
	const viewer = await client('viewer');
	await resources.dataSource.getRepository(MiClip).update('privacy-gate', { isPublic: false });
	const driver = resources.dataSource.driver;
	const replicated = driver.isReplicated;
	const runners = vi.spyOn(resources.dataSource, 'createQueryRunner');
	try {
		driver.isReplicated = true;
		viewer.send('connect', { id: 'gate', channel: 'clip', params: { clipId: 'privacy-gate' }, pong: true });
		await viewer.fence();
		expect(runners).toHaveBeenCalledWith('master');
		expect(viewer.messages).not.toContainEqual({ type: 'connected', body: { id: 'gate' } });
	} finally {
		driver.isReplicated = replicated;
		runners.mockRestore();
	}
});
