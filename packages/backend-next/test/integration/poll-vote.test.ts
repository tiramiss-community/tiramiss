/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { MiAccessToken, MiBlocking, MiFollowing, MiMeta, MiNote, MiPoll, MiPollVote, MiRelay, MiUser, MiUserKeypair } from 'backend-upstream/entities';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { createDeliverJobHandler } from '../../src/composition/deliver-job.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { createPollEndedReader } from '../../src/platform/database/poll-ended.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { baseQueueOptions } from '../../src/platform/job-queue/connection.js';
import { DELIVER } from '../../src/platform/job-queue/deliver.js';
import { generateRsaKeyPair } from '../../src/platform/key-pair.js';
import { createLogger } from '../../src/platform/logger.js';
import { openDeliverWorker } from '../helpers/business-jobs.js';
import { createTestDatabase } from '../helpers/database.js';
import { verifyLdSignature } from '../helpers/ld-signature.js';
import { startInboxRecorder } from '../helpers/outbound-http-fakes.js';

const codec = createIdCodec('aidx');
const id = () => codec.newId(Date.now());
const viewer = id();
const author = id();
const owner = id();
const moved = id();
const suspended = id();
const viewerToken = 'native0000000346';
const authorToken = 'native1000000346';
const movedToken = 'native2000000346';
const suspendedToken = 'native3000000346';
const readToken = 'poll-vote-without-scope';
const writeToken = 'poll-vote-with-scope';
const movedReadToken = 'moved-poll-vote-without-scope';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let server: ReturnType<typeof serve>;
let origin: string;
let inbox: Awaited<ReturnType<typeof startInboxRecorder>>;
let subscriber: Redis;
let queue: Queue;
let stopWorker: () => Promise<void>;
let publicKey: string;
const events: { channel: string; message: unknown }[] = [];

async function seedNote(fields: Partial<MiNote> = {}, poll: Partial<MiPoll> = {}) {
	const noteId = id();
	const note = { id: noteId, userId: author, text: 'poll?', visibility: 'public' as const, localOnly: true, hasPoll: true, userHost: null, ...fields };
	await resources.dataSource.getRepository(MiNote).insert(note);
	if (note.hasPoll) {
		await resources.dataSource.getRepository(MiPoll).insert({
			noteId, userId: note.userId, userHost: note.userHost, noteVisibility: note.visibility, choices: ['a', 'b'], votes: [0, 0], multiple: false,
			...poll,
		});
	}
	return noteId;
}

function post(endpoint: string, body: object, token: string | null = viewerToken) {
	return fetch(`${origin}/api/notes/${endpoint}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', ...(token === null ? {} : { Authorization: `Bearer ${token}` }) },
		body: JSON.stringify(body),
	});
}

const vote = (noteId: string, choice: number, token?: string | null) => post('polls/vote', { noteId, choice }, token);
const voted = (noteId: string) => events.filter(event => event.channel === `noteStream:${noteId}`);

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	inbox = await startInboxRecorder();
	resources = await connectResources(database.config, createLogger('poll-vote-test', () => {}));
	const db = resources.dataSource;
	await db.getRepository(MiMeta).insert({ id: 'singleton', federation: 'all' });
	await db.getRepository(MiUser).insert([
		{ id: viewer, username: 'viewer', usernameLower: 'viewer', token: viewerToken },
		{ id: author, username: 'author', usernameLower: 'author', token: authorToken },
		{ id: owner, username: 'remote', usernameLower: 'remote', host: 'remote.test', uri: 'https://remote.test/users/actor',
			inbox: `${inbox.origin}/inbox/owner`, sharedInbox: `${inbox.origin}/inbox/shared-owner` },
		{ id: moved, username: 'moved', usernameLower: 'moved', token: movedToken, movedToUri: 'https://remote.test/users/other' },
		{ id: suspended, username: 'suspended', usernameLower: 'suspended', token: suspendedToken, isSuspended: true, movedToUri: 'https://remote.test/users/other' },
	]);
	await db.getRepository(MiAccessToken).insert([
		{ id: id(), userId: viewer, token: readToken, hash: readToken, permission: ['read:account'] },
		{ id: id(), userId: viewer, token: writeToken, hash: writeToken, permission: ['write:votes'] },
		{ id: id(), userId: moved, token: movedReadToken, hash: movedReadToken, permission: ['read:account'] },
	]);
	const keypair = await generateRsaKeyPair();
	publicKey = keypair.publicKeyPem;
	await db.getRepository(MiUserKeypair).insert([viewer, author].map(userId => ({ userId, publicKey: publicKey, privateKey: keypair.privateKeyPem })));

	subscriber = new Redis(database.config.redisForPubsub);
	await subscriber.subscribe(new URL(database.config.url).host);
	subscriber.on('message', (_host, raw) => events.push(JSON.parse(raw)));
	const app = createBackendHttpApp(resources, database.config);
	server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
	await once(server, 'listening');
	origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

	const connection = { redis: database.config.redisForJobQueue, connectTimeoutMs: 5000, logger: resources.logger };
	queue = new Queue(DELIVER, baseQueueOptions(connection.redis, DELIVER, connection.connectTimeoutMs));
	const handler = createDeliverJobHandler(resources, database.config);
	const stop = await openDeliverWorker({ ...connection, config: {}, process: handler.process, reportFailure: error => {
		throw error;
	} });
	stopWorker = async () => {
		await stop();
		await handler.idle();
	};
});

afterAll(async () => {
	await new Promise<void>((resolve, reject) => server ? server.close(error => error ? reject(error) : resolve()) : resolve());
	await resources?.pollVoteEffects.idle();
	await stopWorker?.();
	await queue?.obliterate({ force: true });
	await queue?.close();
	subscriber?.disconnect();
	await resources?.close();
	await inbox?.close();
	await database?.close();
});

test('checks credentials, suspension, move and scope before accepting a vote', async () => {
	const note = await seedNote();
	for (const [token, status, code] of [
		[null, 401, 'CREDENTIAL_REQUIRED'], ['unknown', 401, 'AUTHENTICATION_FAILED'],
		[suspendedToken, 403, 'YOUR_ACCOUNT_SUSPENDED'], [movedToken, 403, 'YOUR_ACCOUNT_MOVED'],
		[movedReadToken, 403, 'YOUR_ACCOUNT_MOVED'], [readToken, 403, 'PERMISSION_DENIED'],
	] as const) {
		const response = await post('polls/vote', {}, token);
		expect(response.status).toBe(status);
		expect(await response.json()).toHaveProperty('error.code', code);
	}
	expect((await vote(note, 0, writeToken)).status).toBe(204);
	expect((await fetch(`${origin}/api/notes/polls/vote`)).status).toBe(405);
});

test('keeps expired, invalid choice, missing poll, block and visibility precedence', async () => {
	const noPoll = await seedNote({ hasPoll: false });
	const expired = await seedNote({}, { expiresAt: new Date(0) });
	const specified = await seedNote({ visibility: 'specified' });
	const followers = await seedNote({ visibility: 'followers' });
	const mention = await seedNote({ visibility: 'followers', mentions: [viewer] });
	const reply = await seedNote({ visibility: 'followers', replyUserId: viewer });

	const blocking = resources.dataSource.getRepository(MiBlocking);
	const block = id();
	await blocking.insert({ id: block, blockerId: author, blockeeId: viewer });
	for (const [note, choice, code] of [
		[id(), 0, 'NO_SUCH_NOTE'], [specified, 0, 'NO_SUCH_NOTE'], [followers, 0, 'NO_SUCH_NOTE'],
		[noPoll, 0, 'NO_POLL'], [expired, -1, 'YOU_HAVE_BEEN_BLOCKED'], [mention, 0, 'YOU_HAVE_BEEN_BLOCKED'],
	] as const) {
		const response = await vote(note, choice);
		expect(response.status).toBe(400);
		expect(await response.json()).toHaveProperty('error.code', code);
		expect(voted(note)).toHaveLength(0);
	}
	await blocking.delete(block);
	const publicPoll = await seedNote();
	for (const [note, choice, code] of [[expired, -1, 'ALREADY_EXPIRED'], [publicPoll, -1, 'INVALID_CHOICE'], [publicPoll, 2, 'INVALID_CHOICE'], [publicPoll, 0.5, 'INVALID_PARAM']] as const) {
		const response = await vote(note, choice);
		expect(response.status).toBe(400);
		expect(await response.json()).toHaveProperty('error.code', code);
	}
	const followed = id();
	const followings = resources.dataSource.getRepository(MiFollowing);
	await followings.insert({ id: followed, followerId: viewer, followeeId: author });
	try {
		expect((await vote(followers, 0)).status).toBe(204);
		expect((await vote(mention, 0)).status).toBe(204);
		expect((await vote(reply, 0)).status).toBe(204);
		expect((await vote(specified, 0, authorToken)).status).toBe(204);
	} finally {
		await followings.delete(followed);
	}
});

test('stores single and multiple choices, publishes stream envelopes and supplies rendering and poll-ended targets', async () => {
	const single = await seedNote();
	expect((await vote(single, 0)).status).toBe(204);
	expect(await (await vote(single, 1)).json()).toHaveProperty('error.code', 'ALREADY_VOTED');

	const multiple = await seedNote({}, { multiple: true });
	expect((await vote(multiple, 1)).status).toBe(204);
	expect(await (await vote(multiple, 1)).json()).toHaveProperty('error.code', 'ALREADY_VOTED');
	expect((await vote(multiple, 0)).status).toBe(204);
	const notes = await post('show', { noteId: multiple });
	expect(notes.status).toBe(200);
	expect(await notes.json()).toHaveProperty('poll.choices', [{ text: 'a', votes: 1, isVoted: true }, { text: 'b', votes: 1, isVoted: true }]);
	expect(await createPollEndedReader(resources.dataSource.manager).readLocalVoterIds(multiple)).toEqual([viewer, viewer]);
	await vi.waitFor(() => expect(voted(multiple).map(event => event.message)).toEqual([1, 0].map(choice => ({
		type: 'pollVoted', body: { id: multiple, userId: author, visibility: 'public', visibleUserIds: [], body: { choice, userId: viewer } },
	}))));
});

test('concurrent votes from distinct voters each increment the persisted tally', async () => {
	const noteId = await seedNote();
	const responses = await Promise.all([vote(noteId, 1), vote(noteId, 1, authorToken)]);
	expect(responses.map(response => response.status)).toEqual([204, 204]);
	const db = resources.dataSource;
	expect((await db.getRepository(MiPoll).findOneByOrFail({ noteId })).votes).toEqual([0, 2]);
	const rows = await db.getRepository(MiPollVote).findBy({ noteId });
	expect(rows.map(({ userId }) => userId).sort()).toEqual([author, viewer].sort());
});

test.each([false, true])('a vote re-read failure keeps the row without tally or effects (remote=%s)', async remote => {
	const uri = remote ? 'https://remote.test/notes/reread' : null;
	const noteId = await seedNote(remote ? { userId: owner, userHost: 'remote.test', uri, localOnly: false } : { localOnly: false });
	const db = resources.dataSource;
	const votes = db.getRepository(MiPollVote);
	const find = vi.spyOn(votes, 'findOneOrFail').mockRejectedValueOnce(new Error('vote row missing from read target'));
	try {
		const response = await vote(noteId, 1);
		expect(response.status).toBe(500);
		expect(await response.json()).toHaveProperty('error.code', 'INTERNAL_ERROR');
		const [row] = await votes.findBy({ noteId });
		expect(row).toMatchObject({ userId: viewer, choice: 1 });
		expect(find).toHaveBeenCalledWith({ where: { id: row.id } });
		expect((await db.getRepository(MiPoll).findOneByOrFail({ noteId })).votes).toEqual([0, 0]);
		await resources.pollVoteEffects.idle();
		expect(voted(noteId)).toHaveLength(0);
		expect((await queue.getJobs()).some(job => job.data.content.includes(uri ?? noteId))).toBe(false);
		expect(await (await vote(noteId, 1)).json()).toHaveProperty('error.code', 'ALREADY_VOTED');
	} finally {
		find.mockRestore();
	}
});

test('a tally failure keeps the vote row and initiates neither stream nor federation', async () => {
	const noteId = await seedNote({ localOnly: false }, { votes: [2147483647, 0] });
	const response = await vote(noteId, 0);
	expect(response.status).toBe(500);
	const db = resources.dataSource;
	expect(await db.getRepository(MiPollVote).findBy({ noteId })).toEqual([expect.objectContaining({ userId: viewer, choice: 0 })]);
	expect((await db.getRepository(MiPoll).findOneByOrFail({ noteId })).votes).toEqual([2147483647, 0]);
	await resources.pollVoteEffects.idle();
	expect(voted(noteId)).toHaveLength(0);
	expect((await vote(noteId, 0)).status).toBe(400);
});

test('delivers remote Create to the personal inbox and retries the same body through the ordinary worker', async () => {
	const noteId = await seedNote({ userId: owner, userHost: 'remote.test', uri: 'https://remote.test/notes/question', localOnly: false });
	inbox.respond('/inbox/owner', 503);
	expect((await vote(noteId, 1)).status).toBe(204);
	const [stored] = await resources.dataSource.getRepository(MiPollVote).findBy({ noteId });
	const [delayed] = await vi.waitFor(async () => {
		const jobs = await queue.getDelayed();
		expect(jobs).toHaveLength(1);
		return jobs;
	}, { timeout: 10000 });
	expect(delayed).toMatchObject({ attemptsMade: 1, opts: { attempts: 12, backoff: { type: 'custom' } },
		data: { user: { id: viewer }, isSharedInbox: false, to: `${inbox.origin}/inbox/owner` } });
	expect(delayed.delay).toBeGreaterThanOrEqual(60000);
	expect(delayed.delay).toBeLessThanOrEqual(72000);
	const actor = `${database.config.url}/users/${viewer}`;
	const voteUri = `${actor}#votes/${stored.id}`;
	const to = ['https://remote.test/users/actor'];
	expect(JSON.parse(delayed.data.content)).toEqual({
		'@context': expect.any(Array), id: `${voteUri}/activity`, actor, type: 'Create', to, published: expect.any(String),
		object: { id: voteUri, type: 'Note', attributedTo: actor, to, inReplyTo: 'https://remote.test/notes/question', name: 'b' },
	});
	inbox.respond('/inbox/owner', 202);
	await delayed.promote();
	await vi.waitFor(async () => expect(await delayed.getState()).toBe('completed'), { timeout: 10000 });
	const deliveries = inbox.deliveries.filter(delivery => delivery.path === '/inbox/owner');
	expect(deliveries.map(delivery => delivery.body)).toEqual([delayed.data.content, delayed.data.content]);
	expect(deliveries.map(delivery => delivery.verify(publicKey))).toEqual([{ signature: true, digest: true }, { signature: true, digest: true }]);
});

test('sends a fresh Question Update to followers and the accepted relay for the local author', async () => {
	const db = resources.dataSource;
	await db.getRepository(MiFollowing).insert({ id: id(), followerId: owner, followeeId: author, followerHost: 'remote.test',
		followerInbox: `${inbox.origin}/inbox/individual`, followerSharedInbox: `${inbox.origin}/inbox/followers` });
	await db.getRepository(MiRelay).insert({ id: id(), status: 'accepted', inbox: `${inbox.origin}/inbox/relay` });
	const localOnly = await seedNote();
	const federation = await seedNote({ localOnly: false });
	expect((await vote(localOnly, 0)).status).toBe(204);
	expect((await vote(federation, 1)).status).toBe(204);
	await resources.pollVoteEffects.idle();
	await vi.waitFor(() => expect(inbox.deliveries.filter(delivery => ['/inbox/followers', '/inbox/relay'].includes(delivery.path))).toHaveLength(2), { timeout: 10000 });
	const [followers, relay] = ['/inbox/followers', '/inbox/relay'].map(path => inbox.deliveries.find(delivery => delivery.path === path)!);
	const activity = JSON.parse(followers.body);
	expect(activity).toMatchObject({
		id: expect.stringContaining(`/users/${author}#updates/`),
		type: 'Update', actor: `${database.config.url}/users/${author}`,
		to: ['https://www.w3.org/ns/activitystreams#Public'],
		object: { id: `${database.config.url}/notes/${federation}`, type: 'Question', oneOf: [
			{ name: 'a', replies: { totalItems: 0 } }, { name: 'b', replies: { totalItems: 1 } },
		] },
	});
	expect(followers.keyId).toBe(`${database.config.url}/users/${author}#main-key`);
	expect(followers.verify(publicKey)).toEqual({ signature: true, digest: true });
	expect(relay.verify(publicKey)).toEqual({ signature: true, digest: true });
	const { signature, ...relayed } = JSON.parse(relay.body);
	expect(signature.creator).toBe(followers.keyId);
	expect(relayed).toEqual(activity);
	expect(await verifyLdSignature(JSON.parse(relay.body), publicKey)).toBe(true);
	expect(inbox.deliveries.some(delivery => delivery.body.includes(localOnly) || delivery.path === '/inbox/individual')).toBe(false);
});
