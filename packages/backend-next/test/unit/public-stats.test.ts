/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test, vi } from 'vitest';
import { readPublicStats } from '../../src/modules/stats/public.js';
import { pinnedPublicStats, pinnedStatsMeta } from '../helpers/pinned-public-stats.js';
import { createDataSource, databaseOptions } from '../../src/platform/database/data-source.js';
import { createPinnedDiagnosticSource } from '../helpers/pinned-database-diagnostics.js';
import { testConfig } from '../helpers/database.js';

test.each([[0, 0, 0, 0, 0, 0], [29, 17, 9, 4, 6, 3], [-1, 0, 12, 7, 1, 2]])('matches pinned stats projection and exact chart/count ordering: %j', async (...values) => {
	const [notesLocal, notesRemote, usersLocal, usersRemote, reactions, instances] = values;
	const execute = async (pinned: boolean) => {
		const calls: unknown[] = [];
		const chart = (series: string, local: number, remote: number) => async (...args: unknown[]) => {
			calls.push([series, ...args]); return { local: { total: [local] }, remote: { total: [remote] } };
		};
		const count = (name: string, value: number) => async (options?: unknown) => {
			calls.push([name, options]); return value;
		};
		const notes = chart('notes', notesLocal, notesRemote), users = chart('users', usersLocal, usersRemote);
		const reactionCount = count('reactions', reactions), instanceCount = count('instances', instances);
		const result = pinned ? await pinnedPublicStats({
			notesChart: { getChart: notes }, usersChart: { getChart: users },
			noteReactionsRepository: { count: reactionCount }, instancesRepository: { count: instanceCount },
		}) : await readPublicStats({ readChart: (series, ...args) => (series === 'notes' ? notes : users)(...args), reactions: () => reactionCount({ cache: 3600000 }), instances: () => instanceCount({ cache: 3600000 }) });
		return { result, calls };
	};
	expect(await execute(false)).toEqual(await execute(true));
});

test.each(['notes', 'users', 'reactions', 'instances'])('retrieval failure at %s rejects without substituting zero', async failure => {
	const calls: string[] = [];
	const run = async (name: string) => {
		calls.push(name); if (name === failure) {
			throw new Error(name);
		} return { local: { total: [0] }, remote: { total: [0] } };
	};
	await expect(readPublicStats({ readChart: async series => run(series), reactions: async () => {
		await run('reactions'); return 0;
	}, instances: async () => {
		await run('instances'); return 0;
	} })).rejects.toThrow(failure);
	expect(calls).toEqual(failure === 'notes' ? ['notes'] : failure === 'users' ? ['notes', 'users'] : ['notes', 'users', 'reactions', 'instances']);
});

test.each([['production', false], ['development', false], ['production', true], ['test', false]] as const)('runtime query cache matches pinned activation %s disableCache=%s; migration has no cache', (environment, disableCache) => {
	const config = testConfig();
	vi.stubEnv('NODE_ENV', environment);
	try {
		const pinned = createPinnedDiagnosticSource(config, { environment, disableCache, sink: { info() {}, warn() {}, error() {} } });
		const next = createDataSource({ ...config.database, disableCache }, 30000, undefined, config.redis);
		if (typeof next.options.cache === 'object') {
			const { provider, ...cache } = next.options.cache;
			expect(provider).toBeTypeOf('function');
			expect(cache).toEqual(pinned.options.cache);
		} else {
			expect(next.options.cache).toEqual(pinned.options.cache);
		}
		expect(databaseOptions({ ...config.database, disableCache })).not.toHaveProperty('cache');
		expect(databaseOptions({ ...config.database, disableCache })).not.toHaveProperty('disableCache');
	} finally {
		vi.unstubAllEnvs();
	}
});

test('pinned stats metadata allows guests and leaves GET and HTTP public caching disabled', () => {
	expect(pinnedStatsMeta.requireCredential).toBe(false);
	expect(pinnedStatsMeta).not.toHaveProperty('allowGet');
	expect(pinnedStatsMeta).not.toHaveProperty('cacheSec');
});
