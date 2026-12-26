/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { EventEmitter } from 'node:events';
import { Agent as HttpAgent } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
import { BullMQQueueManager } from '@mokurokujs/bullmq-adapter';
import { JobRuntime } from '@mokurokujs/core';
import { MiEmoji } from 'backend-upstream/entities';
import { afterEach, expect, test, vi } from 'vitest';
import { connectResources } from '../../src/platform/connect-resources.js';
import * as database from '../../src/platform/database/data-source.js';
import { createLogger } from '../../src/platform/logger.js';
import { testConfig } from '../helpers/database.js';

vi.mock('ioredis', () => ({
	Redis: class extends EventEmitter {
		status = 'ready';
		async connect() {}
		async ping() {}
		async subscribe() {}
		disconnect() {
			this.status = 'end';
			this.emit('end');
		}
	},
}));

vi.mock(import('../../src/composition/outbound-http.js'), () => ({
	createOutboundHttpClient: () => ({
		defaultAgents: () => ({ http: new HttpAgent(), https: new HttpsAgent() }),
		send: async () => {
			throw new Error('Unexpected request in emoji resource test');
		},
		getJson: async () => {
			throw new Error('Unexpected preview acquisition in emoji resource test');
		},
		getHtml: async () => {
			throw new Error('Unexpected HTML acquisition in emoji resource test');
		},
		close: async () => {},
	}),
}));

afterEach(() => vi.restoreAllMocks());

test('public actor emoji resources insert distinct aid IDs within one millisecond', async () => {
	const config = { ...testConfig(), id: 'aid' } as const;
	const source = database.createDataSource(config.database);
	const repository = source.getRepository(MiEmoji);
	const rows = new Map<string, MiEmoji>();
	vi.spyOn(database, 'createDataSource').mockReturnValue(source);
	vi.spyOn(source, 'initialize').mockResolvedValue(source);
	const schedule = vi.fn(async () => undefined);
	vi.spyOn(BullMQQueueManager.prototype, 'getOrCreateQueue').mockReturnValue({ upsertJobScheduler: schedule, getJobSchedulers: async () => [] } as never);
	vi.spyOn(JobRuntime.prototype, 'ready').mockResolvedValue();
	vi.spyOn(JobRuntime.prototype, 'stop').mockResolvedValue();
	vi.spyOn(Date, 'now').mockReturnValue(1800000000000);
	vi.spyOn(repository, 'findBy').mockResolvedValue([]);
	vi.spyOn(repository, 'insert').mockImplementation(async input => {
		const row = input as MiEmoji;
		if (rows.has(row.id)) {
			throw new Error('duplicate emoji primary key');
		}
		rows.set(row.id, row);
		return { identifiers: [{ id: row.id }], generatedMaps: [], raw: [] };
	});
	vi.spyOn(repository, 'findOneOrFail').mockImplementation(async options => {
		const { id } = options.where as { id: string };
		return rows.get(id)!;
	});

	const resources = await connectResources(config, createLogger('emoji-test', () => {}));
	try {
		expect(schedule).toHaveBeenCalledWith('cleanRemoteNotes', { pattern: '0 4 * * *', immediately: false }, expect.objectContaining({ name: 'cleanRemoteNotes' }));
		const tag = (name: string) => ({ type: 'Emoji', name: `:${name}:`, icon: { url: `https://remote.test/${name}.png` } });
		const result = await resources.remoteEmojis.extract([tag('wave'), tag('spark')], 'remote.test');
		const later = await resources.remoteEmojis.extract([tag('star')], 'remote.test');
		expect(result.map(row => row.name)).toEqual(['wave', 'spark']);
		expect(later.map(row => row.name)).toEqual(['star']);
		const insertedIds = [...rows.keys()];
		expect(insertedIds).toHaveLength(3);
		const firstSuffix = Number.parseInt(insertedIds[0].slice(-2), 36);
		const expectedIds = [0, 1, 2].map(offset => `aw09u680${((firstSuffix + offset) % (36 ** 2)).toString(36).padStart(2, '0')}`);
		expect(insertedIds).toEqual(expectedIds);
	} finally {
		await resources.close();
	}
});

test('normal startup waits for obsolete scheduler removal and closes resources if removal fails', async () => {
	const config = testConfig();
	const source = database.createDataSource(config.database);
	Object.defineProperty(source, 'isInitialized', { value: true });
	vi.spyOn(database, 'createDataSource').mockReturnValue(source);
	vi.spyOn(source, 'initialize').mockResolvedValue(source);
	const destroy = vi.spyOn(source, 'destroy').mockResolvedValue();
	let rejectRemoval!: (error: Error) => void;
	const removal = new Promise<boolean>((_, reject) => {
		rejectRemoval = reject;
	});
	const removeJobScheduler = vi.fn(() => removal);
	vi.spyOn(BullMQQueueManager.prototype, 'getOrCreateQueue').mockReturnValue({
		upsertJobScheduler: async () => undefined,
		getJobSchedulers: async () => [{ key: 'old-chart-key' }],
		removeJobScheduler,
	} as never);
	vi.spyOn(JobRuntime.prototype, 'ready').mockResolvedValue();
	const stop = vi.spyOn(JobRuntime.prototype, 'stop').mockResolvedValue();
	let settled = false;
	const failure = Error('scheduler removal failed');
	const startup = connectResources(config, createLogger('scheduler-test', () => {}));
	void startup.then(() => {
		settled = true;
	}, () => {
		settled = true;
	});
	const rejected = expect(startup).rejects.toBe(failure);
	await vi.waitFor(() => expect(removeJobScheduler).toHaveBeenCalledOnce());
	expect(settled).toBe(false);
	expect(stop).not.toHaveBeenCalled();
	rejectRemoval(failure);
	await rejected;
	expect(stop).toHaveBeenCalledOnce();
	expect(destroy).toHaveBeenCalledOnce();
});
