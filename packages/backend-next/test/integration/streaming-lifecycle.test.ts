/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterEach, expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import { Redis } from 'ioredis';
import { WebSocket } from 'ws';
import { emptyStreamFacts } from '../../src/modules/stream/public.js';
import { openStreamingServer } from '../../src/platform/streaming-server.js';
import { closeHttp, listenHttp, registerHttpDrain } from '../../src/processes/http.js';
import { testConfig } from '../helpers/database.js';
import type { QueueStatsReader } from '../../src/modules/queue/public.js';
import type { StreamingPorts } from '../../src/platform/streaming-server.js';

const logger = { info() {}, error() {} };
const delay = () => new Promise(resolve => setTimeout(resolve, 25));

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
 socket.once('open', resolve); socket.once('error', reject); 
});
	return { socket, messages };
}

afterEach(() => {
 vi.useRealTimers(); 
});

test.each(['guest', 'authenticated'] as const)('%s connections accept 1 MiB and reject oversized fragmented messages with 1009', async actor => {
	const running = await start(ports(actor === 'guest' ? { authenticate: async () => null, readFacts: async () => emptyStreamFacts(null) } : {}));
	const client = await connect(running.address);
	const redis = new Redis(testConfig().redis);
	const limit = 1024 * 1024;
	try {
		const command = JSON.stringify({ type: 'subNote', body: { id: 'payload-boundary' } });
		client.socket.send(command.padEnd(limit, ' '));
		const event = { channel: 'noteStream:payload-boundary', message: { type: 'deleted', body: { id: 'payload-boundary', userId: 'a', visibility: 'public', body: {} } } };
		await vi.waitFor(async () => {
			await redis.publish('example.test', JSON.stringify(event));
			expect(client.messages).toContainEqual({ type: 'noteUpdated', body: { id: 'payload-boundary', type: 'deleted', body: {} } });
		});
		let code: number | undefined;
		client.socket.once('close', value => {
			code = value;
		});
		client.socket.send(' '.repeat(limit), { fin: false });
		client.socket.send(' ', { fin: true });
		await vi.waitFor(() => expect(code).toBe(1009));
	} finally {
		redis.disconnect();
		client.socket.terminate();
		await running.close();
	}
});

test('heartbeat pings at each minute and terminates only when the last pong is more than two minutes old', async () => {
	vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
	const running = await start(ports());
	const client = await connect(running.address, false);
	let pings = 0;
	client.socket.on('ping', () => {
 pings++; 
});
	try {
		await vi.advanceTimersByTimeAsync(60000); await delay();
		expect(pings).toBe(1);
		await vi.advanceTimersByTimeAsync(60000); await delay();
		expect(pings).toBe(2);
		expect(client.socket.readyState).toBe(WebSocket.OPEN);
		await vi.advanceTimersByTimeAsync(60000); await delay();
		expect(client.socket.readyState).toBe(WebSocket.CLOSED);
	} finally {
 client.socket.terminate(); await running.close(); 
}
});

test('pong keeps a client alive, activity repeats at five minutes, and close stops timers and subscriber', async () => {
	vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
	let activity = 0;
	let reads = 0;
	const running = await start(ports({ readFacts: async () => {
 reads++; return emptyStreamFacts('me'); 
}, touchActivity: async () => {
 activity++; 
} }));
	const client = await connect(running.address);
	try {
		for (let minute = 0; minute < 5; minute++) {
			await vi.advanceTimersByTimeAsync(60000); await delay();
		}
		expect(client.socket.readyState).toBe(WebSocket.OPEN);
		expect(activity).toBe(2);
		expect(reads).toBe(31);
		await running.close();
		const count = reads;
		await vi.advanceTimersByTimeAsync(600000);
		expect(activity).toBe(2);
		expect(reads).toBe(count);
		const redis = new Redis(testConfig().redis);
		try {
			expect(String(await redis.client('LIST'))).not.toContain(`${testConfig().redis.prefix}:posting-stream`);
		} finally {
 redis.disconnect(); 
}
	} finally {
 client.socket.terminate(); await running.close(); 
}
});

test('shutdown destroys an authenticating upgrade socket and waits for its outstanding database read', async () => {
	const accepted = deferred<void>();
	const authentication = deferred<{ userId: string; canReadAccount: boolean; isSuspended: boolean }>();
	const running = await start(ports({ authenticate: async () => {
 accepted.resolve(); return authentication.promise; 
} }));
	const socket = new WebSocket(`ws://127.0.0.1:${running.address}/streaming?i=token`);
	socket.on('error', () => {});
	await accepted.promise;
	let drained = false;
	const closing = running.close().then(() => {
 drained = true; 
});
	await delay();
	expect(drained).toBe(false);
	authentication.resolve({ userId: 'me', canReadAccount: true, isSuspended: false });
	await closing;
	expect(socket.readyState).toBe(WebSocket.CLOSED);
});

test('shutdown with a pending hidden main render waits before releasing dependencies', async () => {
	const rendering = deferred<void>();
	const rendered = deferred<Record<string, unknown> | null>();
	const running = await start(ports({ repack: async () => {
 rendering.resolve(); return rendered.promise; 
} }));
	const client = await connect(running.address);
	const redis = new Redis(testConfig().redis);
	try {
		client.socket.send(JSON.stringify({ type: 'connect', body: { id: 'm', channel: 'main', pong: true } }));
		await vi.waitFor(() => expect(client.messages).toHaveLength(1));
		await redis.publish('example.test', JSON.stringify({ channel: 'mainStream:me', message: { type: 'notification', body: { note: { id: 'n', isHidden: true } } } }));
		await rendering.promise;
		let drained = false;
		const closing = running.close().then(() => {
 drained = true; 
});
		await delay(); expect(drained).toBe(false);
		rendered.resolve({ id: 'n', text: 'private' });
		await closing;
		expect(client.messages).toHaveLength(1);
	} finally {
 redis.disconnect(); client.socket.terminate(); await running.close(); 
}
});

test('guest queueStats shares one listener and denied same-ID main replacement disposes it', async () => {
	const listeners = new Set<(sample: any) => void>();
	const running = await start(ports({ authenticate: async () => null, readFacts: async () => emptyStreamFacts(null) }), {
		subscribe(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		readLog: () => [],
	});
	const client = await connect(running.address);
	try {
		client.socket.send(JSON.stringify({ type: 'connect', body: { id: 'q', channel: 'queueStats', pong: true } }));
		await vi.waitFor(() => expect(client.messages).toEqual([{ type: 'connected', body: { id: 'q' } }]));
		client.socket.send(JSON.stringify({ type: 'connect', body: { id: 'duplicate', channel: 'queueStats', pong: true } }));
		client.socket.send(JSON.stringify({ type: 'ch', body: { id: 'q', type: 'requestLog', body: { id: 'request', length: 1 } } }));
		await vi.waitFor(() => expect(client.messages).toHaveLength(2));
		expect(listeners.size).toBe(1);
		expect(client.messages[1]).toEqual({ type: 'channel', body: { id: 'q', type: 'statsLog', body: [] } });
		client.socket.send(JSON.stringify({ type: 'connect', body: { id: 'q', channel: 'main', pong: true } }));
		await vi.waitFor(() => expect(listeners.size).toBe(0));
		expect(client.messages).toHaveLength(2);
		client.socket.send(JSON.stringify({ type: 'connect', body: { id: 'q', channel: 'queueStats', pong: true } }));
		await vi.waitFor(() => expect(client.messages).toHaveLength(3));
		await running.close();
		expect(listeners.size).toBe(0);
	} finally {
		client.socket.terminate();
		await running.close();
	}
});

test('upgrade rejects a token without read account before public channel subscription', async () => {
	const running = await start(ports({ authenticate: async () => ({ userId: 'me', canReadAccount: false, isSuspended: false, tokenPermissions: [] }) }));
	try {
		await expect(connect(running.address)).rejects.toThrow('Unexpected server response: 401');
	} finally {
		await running.close();
	}
});

test.each(['disconnect', 'replace'])('pending timeline initialization preserves queued WebSocket %s ordering', async action => {
	const entered = deferred<void>();
	const policies = deferred<{ ltlAvailable: boolean; gtlAvailable: boolean }>();
	const running = await start(ports({ timelinePolicies: async () => {
		entered.resolve(); return policies.promise;
	} }));
	const client = await connect(running.address);
	const redis = new Redis(testConfig().redis);
	try {
		client.socket.send(JSON.stringify({ type: 'connect', body: { id: 't', channel: 'localTimeline', pong: true } }));
		await entered.promise;
		if (action === 'disconnect') {
			client.socket.send(JSON.stringify({ type: 'disconnect', body: { id: 't' } }));
		} else {
			client.socket.send(JSON.stringify({ type: 'connect', body: { id: 't', channel: 'homeTimeline', pong: true } }));
		}
		client.socket.send(JSON.stringify({ type: 'connect', body: { id: 'barrier', channel: 'main', pong: true } }));
		expect(client.messages).toEqual([]);
		policies.resolve({ ltlAvailable: true, gtlAvailable: true });
		await vi.waitFor(() => expect(client.messages).toEqual((action === 'disconnect' ? ['t', 'barrier'] : ['t', 't', 'barrier']).map(id => ({ type: 'connected', body: { id } }))));
		await redis.publish('example.test', JSON.stringify({ channel: 'notesStream', message: { id: 'after', userId: 'author', user: { id: 'author', host: null }, visibility: 'public', createdAt: new Date().toISOString() } }));
		await redis.publish('example.test', JSON.stringify({ channel: 'mainStream:me', message: { type: 'marker', body: {} } }));
		await vi.waitFor(() => expect(client.messages).toContainEqual({ type: 'channel', body: { id: 'barrier', type: 'marker', body: {} } }));
		expect(client.messages.some(message => message.body?.type === 'note')).toBe(false);
	} finally {
		policies.resolve({ ltlAvailable: true, gtlAvailable: true });
		redis.disconnect();
		client.socket.terminate();
		await running.close();
	}
});

test('broadcast reaches subscribed users and guests without a channel, and stops after disconnect', async () => {
	let authenticated = 0;
	const running = await start(ports({
		authenticate: async () => ++authenticated === 1 ? { userId: 'me', canReadAccount: true, isSuspended: false } : null,
		readFacts: async userId => ({ ...emptyStreamFacts(userId), ugcVisibilityForVisitor: 'none' }),
	}));
	const user = await connect(running.address);
	const guest = await connect(running.address);
	const redis = new Redis(testConfig().redis);
	try {
		user.socket.send(JSON.stringify({ type: 'connect', body: { id: 'm', channel: 'main', pong: true } }));
		await vi.waitFor(() => expect(user.messages).toHaveLength(1));
		const event = { type: 'emojiAdded', body: { emoji: { name: 'wave' } } };
		await redis.publish('example.test', JSON.stringify({ channel: 'broadcast', message: event }));
		await vi.waitFor(() => {
			expect(user.messages).toContainEqual(event);
			expect(guest.messages).toEqual([event]);
		});
		guest.socket.close();
		await new Promise<void>(resolve => guest.socket.once('close', () => resolve()));
		const next = { type: 'emojiDeleted', body: { emojis: ['wave'] } };
		await redis.publish('example.test', JSON.stringify({ channel: 'broadcast', message: next }));
		await vi.waitFor(() => expect(user.messages).toContainEqual(next));
		expect(guest.messages).toEqual([event]);
	} finally {
		redis.disconnect();
		user.socket.terminate();
		guest.socket.terminate();
		await running.close();
	}
});

test('wire note aliases retain reference counts and malformed frames leave the connection usable', async () => {
	const running = await start(ports());
	const client = await connect(running.address);
	const redis = new Redis(testConfig().redis);
	const event = { channel: 'noteStream:n', message: { type: 'deleted', body: { id: 'n', userId: 'author', visibility: 'public', body: {} } } };
	const send = (type: string, id = 'n') => client.socket.send(JSON.stringify({ type, body: { id } }));
	const barrier = async (id: string) => {
		client.socket.send(JSON.stringify({ type: 'connect', body: { id, channel: 'main', pong: true } }));
		await vi.waitFor(() => expect(client.messages).toContainEqual({ type: 'connected', body: { id } }));
	};
	try {
		for (const frame of ['bad JSON', 'null', '[]', '{}', '{"type":"connect","body":null}', '{"type":"s","body":{"id":1}}']) {
			client.socket.send(frame);
		}
		for (const type of ['subNote', 's', 'sr', 'unsubNote', 'un']) {
			send(type);
		}
		await barrier('m');
		await redis.publish('example.test', JSON.stringify(event));
		await vi.waitFor(() => expect(client.messages).toContainEqual({ type: 'noteUpdated', body: { id: 'n', type: 'deleted', body: {} } }));
		send('un');
		send('disconnect', 'm');
		await barrier('m2');
		await redis.publish('example.test', JSON.stringify(event));
		await redis.publish('example.test', JSON.stringify({ channel: 'broadcast', message: { type: 'marker', body: {} } }));
		await vi.waitFor(() => expect(client.messages.at(-1)).toEqual({ type: 'marker', body: {} }));
		expect(client.messages.filter(message => message.type === 'noteUpdated')).toHaveLength(1);
	} finally {
		redis.disconnect();
		client.socket.terminate();
		await running.close();
	}
});

test('credentials stay at upgrade while following facts change at the ten-second refresh', async () => {
	vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
	let authenticateCalls = 0;
	let revoked = false;
	let following = true;
	let reads = 0;
	const running = await start(ports({
		authenticate: async () => {
			authenticateCalls++;
			return { userId: 'me', canReadAccount: !revoked, isSuspended: revoked, tokenPermissions: revoked ? [] : ['read:account'] };
		},
		readFacts: async () => {
			reads++;
			return { ...emptyStreamFacts('me'), following: new Map(following ? [['author', { withReplies: false }]] : []) };
		},
	}));
	const client = await connect(running.address);
	const redis = new Redis(testConfig().redis);
	const publish = async (id: string) => {
		await redis.publish('example.test', JSON.stringify({ channel: 'noteStream:n', message: { type: 'deleted', body: { id, userId: 'author', visibility: 'followers', body: {} } } }));
		await redis.publish('example.test', JSON.stringify({ channel: 'broadcast', message: { type: 'marker', body: { id } } }));
		await vi.waitFor(() => expect(client.messages.at(-1)).toEqual({ type: 'marker', body: { id } }));
	};
	try {
		revoked = true;
		following = false;
		client.socket.send(JSON.stringify({ type: 's', body: { id: 'n' } }));
		client.socket.send(JSON.stringify({ type: 'connect', body: { id: 'h', channel: 'homeTimeline', pong: true } }));
		await vi.waitFor(() => expect(client.messages).toContainEqual({ type: 'connected', body: { id: 'h' } }));
		await publish('before-refresh');
		expect(client.messages).toContainEqual({ type: 'noteUpdated', body: { id: 'before-refresh', type: 'deleted', body: {} } });
		await vi.advanceTimersByTimeAsync(10000);
		expect(reads).toBe(2);
		await publish('after-refresh');
		expect(client.messages.some(message => message.type === 'noteUpdated' && message.body.id === 'after-refresh')).toBe(false);
		expect(authenticateCalls).toBe(1);
		expect(client.socket.readyState).toBe(WebSocket.OPEN);
	} finally {
		redis.disconnect();
		client.socket.terminate();
		await running.close();
	}
});

test('disconnect and shutdown retain an already started facts refresh until it settles', async () => {
	vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
	const refresh = deferred<ReturnType<typeof emptyStreamFacts>>();
	let reads = 0;
	const running = await start(ports({ readFacts: async () => ++reads === 1 ? emptyStreamFacts('me') : refresh.promise }));
	const client = await connect(running.address);
	try {
		await vi.advanceTimersByTimeAsync(10000);
		expect(reads).toBe(2);
		client.socket.terminate();
		let drained = false;
		const closing = running.close().then(() => {
			drained = true;
		});
		await delay();
		expect(drained).toBe(false);
		refresh.resolve(emptyStreamFacts('me'));
		await closing;
		await vi.advanceTimersByTimeAsync(300000);
		expect(reads).toBe(2);
	} finally {
		refresh.resolve(emptyStreamFacts('me'));
		client.socket.terminate();
		await running.close();
	}
});
