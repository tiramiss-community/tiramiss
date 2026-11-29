/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, expect, test, vi } from 'vitest';
import { createServerStats } from '../../../src/platform/server-stats.js';
import { createStreamChannelRegistry, emptyStreamFacts } from '../../../src/modules/stream/public.js';

const corpusBytes = readFileSync(new URL('../../../../../docs/superpowers/compatibility/server-stats/corpus.json', import.meta.url));
const corpus = JSON.parse(corpusBytes.toString());
const oracle = JSON.parse(readFileSync(new URL('../../../../../docs/superpowers/compatibility/server-stats/observations.json', import.meta.url), 'utf8'));
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const summary = (samples: unknown[]) => ({ count: samples.length, first: samples[0] ?? null, last: samples.at(-1) ?? null, sha256: hash(JSON.stringify(samples)) });
afterEach(() => vi.useRealTimers());

test('recorded oracle uses this corpus and the fixed upstream revision', () => {
	expect(oracle.upstreamCommit).toBe('8e07cf085adf7009583d234a208e30436f020e26');
	expect(oracle.corpusSha256).toBe(hash(corpusBytes));
});

for (const input of corpus.cases) {
	test(`literal upstream producer/channel: ${input.id}`, async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		const metrics = input.metrics ?? corpus.metrics;
		let index = 0;
		const stats = createServerStats({ enabled: input.enabled, metrics: {
			cpu: async () => metrics.cpu + index++, mem: async () => metrics.mem, net: async () => metrics.net, fs: async () => metrics.fs,
		}, onError(error) {
			throw error; 
		} });
		const messages: { type: string; body: unknown }[] = [];
		let listeners = 0;
		const definition = createStreamChannelRegistry({
			facts: () => emptyStreamFacts(null), now: () => 0, send() {}, repack: async () => null, reaction: async () => undefined,
			serverStats: { ...stats, subscribe(listener) {
				listeners++;
				const unsubscribe = stats.subscribe(listener);
				return () => {
					listeners--; unsubscribe(); 
				};
			} },
		}).get('serverStats')!;
		const channel = await definition.create({ params: {}, send: (type, body) => messages.push({ type, body }) });
		await new Promise(resolve => setImmediate(resolve));
		for (let i = 1; i < input.ticks; i++) {
			if (input.disconnectBeforeLast && i === input.ticks - 1) {
				channel!.dispose?.();
			}
			await vi.advanceTimersByTimeAsync(2000);
		}
		for (const body of input.requests) {
			channel!.onMessage?.('requestLog', body);
		}
		if (!input.disconnectBeforeLast) {
			channel!.dispose?.();
		}
		expect({
			intervalMs: input.enabled ? 2000 : null,
			stats: summary(messages.filter(message => message.type === 'stats').map(message => message.body)),
			logs: messages.filter(message => message.type === 'statsLog').map(message => summary(message.body as unknown[])),
			statsListenersAfterDispose: listeners,
		}).toEqual(oracle.cases.find((record: any) => record.id === input.id).expected);
		await stats.close();
	});
}
