/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, expect, test, vi } from 'vitest';
import { createStreamConnection, emptyStreamFacts } from '../../../src/modules/stream/public.js';
import { createServerStats } from '../../../src/platform/server-stats.js';
import { createQueueStats } from '../../../src/platform/queue-stats.js';

const root = new URL('../../../../../docs/superpowers/compatibility/stats-channels/', import.meta.url);
const corpusBytes = readFileSync(new URL('corpus.json', root));
const corpus = JSON.parse(corpusBytes.toString());
const oracle = JSON.parse(readFileSync(new URL('observations.json', root), 'utf8'));
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const summary = (values: unknown[]) => ({ count: values.length, first: values[0] ?? null, last: values.at(-1) ?? null, sha256: hash(JSON.stringify(values)) });
const turn = () => new Promise(resolve => setImmediate(resolve));

afterEach(() => vi.useRealTimers());

test('joint source observations bind the fixed upstream revision and exact request corpus', () => {
	expect(oracle.upstreamCommit).toBe('8e07cf085adf7009583d234a208e30436f020e26');
	expect(oracle.corpusSha256).toBe(hash(corpusBytes));
	expect(oracle.intervals).toEqual([2000, 10000]);
});

test('both public channels preserve immediate/periodic values, 200-item order and different request validation', async () => {
	vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
	vi.setSystemTime(0);
	const errors: unknown[] = [];
	let release!: () => void;
	const started = new Promise<void>(resolve => {
		release = resolve;
	});
	const server = createServerStats({ enabled: true, metrics: {
		cpu: async () => {
			await started;
			return Date.now() / 2000;
		}, mem: async () => ({ total: 20, available: 5, active: 10 }),
		net: async () => ({ rx_sec: 3, tx_sec: 4 }), fs: async () => ({ rIO_sec: 5, wIO_sec: 6 }),
	}, onError: error => errors.push(error) });
	const queue = createQueueStats({ counts: async () => {
		await started;
		return { active: Date.now() / 2000, waiting: 2, delayed: 3 };
	}, subscribeActive: () => () => {}, onError: error => errors.push(error) });
	const messages: any[] = [];
	const connection = createStreamConnection({ facts: () => emptyStreamFacts(null), now: () => 0, send: value => messages.push(value), repack: async () => null, reaction: async () => undefined, serverStats: server, queueStats: queue });
	try {
		for (const name of ['serverStats', 'queueStats']) {
			await connection.receive({ type: 'connect', body: { id: name, channel: name, pong: true } });
		}
		release();
		await turn();
		expect(messages.filter(message => message.body.type === 'stats').map(message => message.body.id).sort()).toEqual(['queueStats', 'serverStats']);
		await vi.advanceTimersByTimeAsync(1999);
		expect(messages.filter(message => message.body.type === 'stats')).toHaveLength(2);
		await vi.advanceTimersByTimeAsync(1);
		expect(messages.filter(message => message.body.id === 'serverStats' && message.body.type === 'stats')).toHaveLength(2);
		expect(messages.filter(message => message.body.id === 'queueStats' && message.body.type === 'stats')).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(7999);
		expect(messages.filter(message => message.body.id === 'queueStats' && message.body.type === 'stats')).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1);
		for (let tick = 2; tick < corpus.sampleCount; tick++) {
			await vi.advanceTimersByTimeAsync(10000);
		}
		for (const name of ['serverStats', 'queueStats']) {
			const stats = messages.filter(message => message.body.id === name && message.body.type === 'stats');
			const requests = [];
			for (const [index, body] of corpus.requests.entries()) {
				const start = messages.length;
				await connection.receive({ type: index % 2 === 0 ? 'ch' : 'channel', body: { id: name, type: 'requestLog', body } });
				requests.push(messages.slice(start).map(message => ({ type: message.body.type, history: summary(message.body.body) })));
			}
			const beforeUnknown = messages.length;
			await connection.receive({ type: 'ch', body: { id: name, type: 'unknown', body: { id: 'unknown', length: 1 } } });
			expect({ samples: summary(stats.map(message => message.body.body)), requests, unknownMessages: messages.length - beforeUnknown }).toEqual(oracle.producer[name]);
		}
		expect(errors).toEqual([]);
	} finally {
		release();
		connection.dispose();
		await Promise.all([server.close(), queue.close()]);
	}
	expect(vi.getTimerCount()).toBe(0);
	const sent = messages.length;
	await vi.advanceTimersByTimeAsync(10000);
	expect(messages).toHaveLength(sent);
});

test.each(corpus.actors as string[])('literal Connection lifecycle for %s disposes replaced/shared/disconnected stats subscriptions', async actor => {
	const listeners = { serverStats: new Set<(sample: any) => void>(), queueStats: new Set<(sample: any) => void>() };
	const reader = (name: keyof typeof listeners) => ({ subscribe(listener: (sample: any) => void) {
		listeners[name].add(listener);
		return () => {
			listeners[name].delete(listener);
		};
	}, readLog: () => [] });
	const messages: unknown[] = [];
	const connection = createStreamConnection({ facts: () => emptyStreamFacts(actor === 'guest' ? null : 'member'), now: () => 0, send: value => messages.push(value), repack: async () => null, reaction: async () => undefined, tokenPermissions: actor === 'read-account-app' ? ['read:account'] : undefined, serverStats: reader('serverStats'), queueStats: reader('queueStats') });
	const connect = (id: string, channel: string) => connection.receive({ type: 'connect', body: { id, channel, pong: true } });
	const publish = (channel: keyof typeof listeners, marker: string) => {
		for (const listener of listeners[channel]) {
			listener({ marker });
		}
	};
	await connect('s', 'serverStats'); await connect('q', 'queueStats');
	await connect('ignored-s', 'serverStats'); await connect('ignored-q', 'queueStats');
	expect([listeners.serverStats.size, listeners.queueStats.size]).toEqual([1, 1]);
	publish('serverStats', 'both-server'); publish('queueStats', 'both-queue');
	await connect('q', 'serverStats');
	expect([listeners.serverStats.size, listeners.queueStats.size]).toEqual([1, 0]);
	publish('serverStats', 'replaced-server'); publish('queueStats', 'replaced-queue');
	await connection.receive({ type: 'disconnect', body: { id: 's' } });
	await connect('q', 'queueStats');
	publish('queueStats', 'reconnected-queue');
	connection.dispose();
	publish('serverStats', 'late-server'); publish('queueStats', 'late-queue');
	expect({ actor, messages, listenersAfterDispose: { serverStats: listeners.serverStats.size, queueStats: listeners.queueStats.size } }).toEqual(oracle.lifecycle.find((record: any) => record.actor === actor));
});
