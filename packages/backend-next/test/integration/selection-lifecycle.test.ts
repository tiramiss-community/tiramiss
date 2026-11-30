/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterEach, expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import { WebSocket } from 'ws';
import { emptyStreamFacts } from '../../src/modules/stream/public.js';
import { openStreamingServer } from '../../src/platform/streaming-server.js';
import { closeHttp, listenHttp, registerHttpDrain } from '../../src/processes/http.js';
import { testConfig } from '../helpers/database.js';
import type { QueueStatsReader } from '../../src/modules/queue/public.js';
import type { StreamingPorts } from '../../src/platform/streaming-server.js';

const logger = { info() {}, error() {} };

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>(done => {
		resolve = done;
	});
	return { promise, resolve };
}

function ports(overrides: Partial<StreamingPorts> = {}): StreamingPorts {
	return { timelinePolicies: async () => ({ ltlAvailable: true, gtlAvailable: true }), authenticate: async () => ({ userId: 'me', canReadAccount: true, isSuspended: false }), readFacts: async () => emptyStreamFacts('me'), hidingFollowing: async () => new Set(), repack: async () => null, reaction: async () => undefined, touchActivity: async () => {}, ...overrides };
}

async function start(port: StreamingPorts, queueStats?: QueueStatsReader) {
	const config = testConfig();
	const server = await listenHttp(new Hono(), config.http);
	const stream = await openStreamingServer(server, { redis: config.redisForPubsub, selfUrl: config.url, ports: port, queueStats, logger, onFailure: () => {} });
	registerHttpDrain(server, stream.close);
	const address = (server.address() as { port: number }).port;
	let closing: Promise<void> | undefined;
	return { server, address, close: () => closing ??= closeHttp(server) };
}

async function connect(address: number, autoPong = true) {
	const socket = new WebSocket(`ws://127.0.0.1:${address}/streaming?i=token`, { autoPong });
	const messages: any[] = [];
	socket.on('message', data => messages.push(JSON.parse(data.toString())));
	await new Promise<void>((resolve, reject) => {
		socket.once('open', resolve);
		socket.once('error', reject);
	});
	return { socket, messages };
}

afterEach(() => {
	vi.useRealTimers();
});

function selection(listMemberships: NonNullable<StreamingPorts['selection']>['listMemberships']): NonNullable<StreamingPorts['selection']> {
	return { ownsList: async () => true, listMemberships, roleAvailable: async () => true, ownsAntenna: async () => true };
}

test('real list subscriptions poll every five seconds and disconnect, replacement and socket close remove timers', async () => {
	vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
	let reads = 0;
	const running = await start(ports({ selection: selection(async () => {
		reads++;
		return new Map();
	}) }));
	const client = await connect(running.address);
	const subscribe = async () => {
		const before = client.messages.length;
		const received = new Promise<void>(resolve => client.socket.once('message', () => resolve()));
		client.socket.send(JSON.stringify({ type: 'connect', body: { id: 'list', channel: 'userList', params: { listId: 'target' }, pong: true } }));
		await received;
		expect(client.messages.length).toBe(before + 1);
	};
	try {
		await subscribe();
		expect(reads).toBe(1);
		await vi.advanceTimersByTimeAsync(4999);
		expect(reads).toBe(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(reads).toBe(2);
		await subscribe();
		await vi.advanceTimersByTimeAsync(5000);
		expect(reads).toBe(4);
		client.socket.send(JSON.stringify({ type: 'disconnect', body: { id: 'list' } }));
		client.socket.send(JSON.stringify({ type: 'connect', body: { id: 'barrier', channel: 'main', pong: true } }));
		await vi.waitFor(() => expect(client.messages.some(m => m.body?.id === 'barrier')).toBe(true));
		await vi.advanceTimersByTimeAsync(5000);
		expect(reads).toBe(4);
		await subscribe();
		const closed = new Promise<void>(resolve => client.socket.once('close', () => resolve()));
		client.socket.close();
		await closed;
		await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
		await vi.advanceTimersByTimeAsync(5000);
		expect(reads).toBe(5);
	} finally {
		client.socket.terminate();
		await running.close();
	}
});

test('shutdown waits for the started membership read and prevents new polls', async () => {
	vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
	const started = deferred<void>();
	const members = deferred<ReadonlyMap<string, { withReplies: boolean | undefined }>>();
	let reads = 0;
	const running = await start(ports({ selection: selection(async () => {
		reads++;
		started.resolve();
		return members.promise;
	}) }));
	const client = await connect(running.address);
	try {
		client.socket.send(JSON.stringify({ type: 'connect', body: { id: 'list', channel: 'userList', params: { listId: 'target' }, pong: true } }));
		await started.promise;
		let drained = false;
		const closing = running.close().then(() => {
			drained = true;
		});
		await vi.waitFor(() => expect(vi.getTimerCount()).toBe(0));
		expect(drained).toBe(false);
		await vi.advanceTimersByTimeAsync(15000);
		expect(reads).toBe(1);
		members.resolve(new Map());
		await closing;
		expect(drained).toBe(true);
	} finally {
		members.resolve(new Map());
		client.socket.terminate();
		await running.close();
	}
});

test('shutdown during list ownership lookup does not start membership reads after the lookup completes', async () => {
	vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
	const started = deferred<void>();
	const ownership = deferred<boolean>();
	let reads = 0;
	const reader = selection(async () => {
		reads++;
		return new Map();
	});
	reader.ownsList = async () => {
		started.resolve();
		return ownership.promise;
	};
	const running = await start(ports({ selection: reader }));
	const client = await connect(running.address);
	try {
		client.socket.send(JSON.stringify({ type: 'connect', body: { id: 'list', channel: 'userList', params: { listId: 'target' }, pong: true } }));
		await started.promise;
		const closing = running.close();
		await vi.waitFor(() => expect(vi.getTimerCount()).toBe(0));
		ownership.resolve(true);
		await closing;
		expect(reads).toBe(0);
	} finally {
		ownership.resolve(true);
		client.socket.terminate();
		await running.close();
	}
});
