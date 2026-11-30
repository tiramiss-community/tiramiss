/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { WebSocket } from 'ws';
import { MiAccessToken, MiApp, MiAntenna, MiFollowing, MiMeta, MiNote, MiRole, MiRoleAssignment, MiUserList, MiUserListMembership, MiUserProfile } from 'backend-upstream/entities';
import { createTestDatabase } from '../helpers/database.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createDataSource } from '../../src/platform/database/data-source.js';
import { createRuntime } from '../../src/composition/create-runtime.js';
import { createBackendHttpApp } from '../../src/composition/note-http.js';
import { openPostingWebSocket } from '../../src/composition/posting-websocket.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { seedRoleHttp } from '../helpers/role-http.js';
import { createPostingStream } from '../../src/platform/posting-stream.js';
import type { Server } from 'node:http';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let source: ReturnType<typeof createDataSource>;
let resources: Awaited<ReturnType<typeof createRuntime>>;
let seed: Awaited<ReturnType<typeof seedRoleHttp>>;
let server: Server;
let wsServer: Awaited<ReturnType<typeof openPostingWebSocket>>;
let port: number;
let listId: string, antennaId: string;
const sockets: WebSocket[] = [];
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	source = await createDataSource(database.config.database).initialize();
	seed = await seedRoleHttp(source);
	for (const actor of [seed.actors.ordinary, seed.actors.root, seed.actors.moderator]) {
		await source.getRepository(MiUserProfile).insert({ userId: actor.id });
	}
	await source
		.getRepository(MiFollowing)
		.insert({ id: seed.codec.newId(Date.now()), followerId: seed.actors.root.id, followeeId: seed.actors.ordinary.id });
	await source.getRepository(MiMeta).update('singleton', { ugcVisibilityForVisitor: 'all' });
	await source.getRepository(MiRole).update(seed.roleId, { isPublic: true, isExplorable: true });
	await source.getRepository(MiRoleAssignment).insert({ id: seed.codec.newId(Date.now()), roleId: seed.roleId, userId: seed.actors.ordinary.id });
	listId = seed.codec.newId(Date.now());
	antennaId = seed.codec.newId(Date.now());
	await source.getRepository(MiUserList).insert({ id: listId, userId: seed.actors.root.id, name: 'stream list' });
	await source.getRepository(MiUserListMembership).insert({ id: seed.codec.newId(Date.now()), userListId: listId, userListUserId: seed.actors.root.id, userId: seed.actors.ordinary.id, withReplies: true });
	await source.getRepository(MiAntenna).insert({ id: antennaId, userId: seed.actors.root.id, name: 'stream antenna', src: 'all', withFile: false, withReplies: true, lastUsedAt: new Date(), keywords: [], excludeKeywords: [], users: [] });
	const appId = seed.codec.newId(Date.now());
	await source.getRepository(MiApp).insert({ id: appId, name: 'selection', description: '', secret: 'test-only', permission: ['read:account'] });
	await source.getRepository(MiAccessToken).insert({ id: seed.codec.newId(Date.now()), userId: seed.actors.root.id, appId, token: 'selection-app', hash: 'selection-app', permission: [] });
	resources = await createRuntime(database.config);
	server = await listenHttp(createBackendHttpApp(resources, database.config), database.config.http);
	wsServer = await openPostingWebSocket(server, resources, database.config, (error) => {
		throw error;
	});
	port = (server.address() as { port: number }).port;
});
afterAll(async () => {
	for (const socket of sockets) {
		socket.terminate();
	}
	await wsServer?.close();
	if (server) {
		await closeHttp(server);
	}
	await resources?.close();
	await source?.destroy();
	await database?.close();
});

async function connect(token?: string, headers?: Record<string, string>) {
	const socket = new WebSocket(`ws://127.0.0.1:${port}/streaming${token ? `?i=${token}` : ''}`, { headers });
	sockets.push(socket);
	const messages: any[] = [];
	socket.on('message', (data) => messages.push(JSON.parse(data.toString())));
	await new Promise<void>((resolve, reject) => {
		socket.once('open', resolve);
		socket.once('error', reject);
	});
	return {
		socket,
		messages,
		async channel(channel: string, id = channel, params: Record<string, unknown> = {}) {
			socket.send(JSON.stringify({ type: 'connect', body: { channel, id, params, pong: true } }));
			await vi.waitFor(() => expect(messages).toContainEqual({ type: 'connected', body: { id } }));
		},
	};
}

async function post(text: string, extra: Record<string, unknown> = {}) {
	const response = await fetch(`http://127.0.0.1:${port}/api/notes/create`, {
		method: 'POST', headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ i: seed.actors.ordinary.token, text, localOnly: true, ...extra }),
	});
	expect(response.status, await response.clone().text()).toBe(200);
	const note = ((await response.json()) as any).createdNote;
	await resources.notePostSave.idle();
	return note;
}

function notes(client: Awaited<ReturnType<typeof connect>>, id: string) {
	return client.messages.filter(m => m.type === 'channel' && m.body.type === 'note' && m.body.id === id).map(m => m.body.body);
}

async function publication(channel: string, type: string, body: unknown) {
	await resources.redis.publish(new URL(database.config.url).host, JSON.stringify({ channel, message: { type, body } }));
}

async function barrier(client: Awaited<ReturnType<typeof connect>>, label: string) {
	await client.channel('hashtag', label, { q: [['barrier']] });
}

test('stored list ownership and five-second membership changes control real producer delivery', async () => {
	const viewer = await connect(seed.actors.root.token);
	const other = await connect(seed.actors.ordinary.token);
	const guest = await connect();
	await viewer.channel('userList', 'list', { listId });
	for (const client of [other, guest]) {
		client.socket.send(JSON.stringify({ type: 'connect', body: { id: 'denied', channel: 'userList', params: { listId }, pong: true } }));
		await barrier(client, 'ownership-barrier');
		expect(client.messages.some(m => m.type === 'connected' && m.body.id === 'denied')).toBe(false);
	}
	const first = await post('list member');
	await vi.waitFor(() => expect(notes(viewer, 'list').some(n => n.id === first.id)).toBe(true));
	// The saved true flag is not projected by upstream's member query.
	const thirdParty = await post('third party target', { i: seed.actors.moderator.token });
	const suppressedReply = await post('reply suppressed despite saved flag', { replyId: thirdParty.id });
	await barrier(viewer, 'reply-projection-barrier');
	expect(notes(viewer, 'list').some(n => n.id === suppressedReply.id)).toBe(false);
	const replyTarget = await post('reply target');
	const reply = await post('self reply', { replyId: replyTarget.id });
	await vi.waitFor(() => expect(notes(viewer, 'list').some(n => n.id === reply.id)).toBe(true));
	await source.getRepository(MiUserListMembership).delete({ userListId: listId });
	await new Promise(resolve => setTimeout(resolve, 5100));
	const removed = await post('removed member');
	await barrier(viewer, 'removed-barrier');
	expect(notes(viewer, 'list').some(n => n.id === removed.id)).toBe(false);
	await source.getRepository(MiUserListMembership).insert({ id: seed.codec.newId(Date.now()), userListId: listId, userListUserId: seed.actors.root.id, userId: seed.actors.ordinary.id, withReplies: true });
	await new Promise(resolve => setTimeout(resolve, 5100));
	const restored = await post('restored member');
	await vi.waitFor(() => expect(notes(viewer, 'list').some(n => n.id === restored.id)).toBe(true));
	await publication(`userListStream:${listId}`, 'updated', { id: 'list-event' });
	await vi.waitFor(() => expect(viewer.messages).toContainEqual({ type: 'channel', body: { id: 'list', type: 'updated', body: { id: 'list-event' } } }));
	viewer.socket.send(JSON.stringify({ type: 'disconnect', body: { id: 'list' } }));
	await barrier(viewer, 'disconnect-barrier');
	const disconnected = await post('after list disconnect');
	await barrier(viewer, 'post-disconnect-barrier');
	expect(notes(viewer, 'list').some(n => n.id === disconnected.id)).toBe(false);
});

test('public explorable Role is checked for every real publication and disappearance suppresses delivery', async () => {
	const guest = await connect();
	await guest.channel('roleTimeline', 'role', { roleId: seed.roleId });
	const first = await post('public role');
	await vi.waitFor(() => expect(notes(guest, 'role').some(n => n.id === first.id)).toBe(true));
	const privateNote = await post('private role', { visibility: 'followers' });
	await barrier(guest, 'private-barrier');
	expect(notes(guest, 'role').some(n => n.id === privateNote.id)).toBe(false);
	for (const column of ['isPublic', 'isExplorable'] as const) {
		await source.getRepository(MiRole).update(seed.roleId, { [column]: false });
		await publication(`roleTimelineStream:${seed.roleId}`, 'updated', { id: column });
		await barrier(guest, `${column}-barrier`);
		expect(guest.messages.some(m => m.body?.body?.id === column)).toBe(false);
		await source.getRepository(MiRole).update(seed.roleId, { [column]: true });
	}
	await publication(`roleTimelineStream:${seed.roleId}`, 'updated', { id: 'available' });
	await vi.waitFor(() => expect(guest.messages.some(m => m.body?.body?.id === 'available')).toBe(true));
	await source.getRepository(MiRole).delete(seed.roleId);
	await publication(`roleTimelineStream:${seed.roleId}`, 'updated', { id: 'deleted-role' });
	await barrier(guest, 'deleted-role-barrier');
	expect(guest.messages.some(m => m.body?.body?.id === 'deleted-role')).toBe(false);
});

test('antenna owner receives existing raw producer events after viewer repack and missing Notes do not poison later delivery', async () => {
	const viewer = await connect('selection-app');
	const other = await connect(seed.actors.ordinary.token);
	await viewer.channel('antenna', 'antenna', { antennaId });
	other.socket.send(JSON.stringify({ type: 'connect', body: { id: 'denied-antenna', channel: 'antenna', params: { antennaId }, pong: true } }));
	await barrier(other, 'antenna-owner-barrier');
	expect(other.messages.some(m => m.type === 'connected' && m.body.id === 'denied-antenna')).toBe(false);
	const note = await post('antenna current');
	await vi.waitFor(() => expect(notes(viewer, 'antenna').some(n => n.id === note.id && n.text === 'antenna current' && n.user.id === seed.actors.ordinary.id)).toBe(true));
	const publisher = createPostingStream(resources.redis, database.config.url);
	await source.getRepository(MiNote).update(note.id, { text: 'changed in storage' });
	await publisher.antenna(antennaId, { id: note.id, text: 'stale raw payload', visibility: 'specified' });
	await vi.waitFor(() => expect(notes(viewer, 'antenna').some(n => n.id === note.id && n.text === 'changed in storage')).toBe(true));
	await source.getRepository(MiNote).delete(note.id);
	const before = notes(viewer, 'antenna').length;
	await publisher.antenna(antennaId, { id: note.id });
	await barrier(viewer, 'missing-note-barrier');
	expect(notes(viewer, 'antenna')).toHaveLength(before);
	await publication(`antennaStream:${antennaId}`, 'updated', { id: 'after-missing' });
	await vi.waitFor(() => expect(viewer.messages.some(m => m.body?.body?.id === 'after-missing')).toBe(true));
	// Antenna existence/ownership is checked at subscription time, as in upstream.
	await source.getRepository(MiAntenna).delete(antennaId);
	await publication(`antennaStream:${antennaId}`, 'updated', { id: 'after-antenna-deletion' });
	await vi.waitFor(() => expect(viewer.messages.some(m => m.body?.body?.id === 'after-antenna-deletion')).toBe(true));
});
