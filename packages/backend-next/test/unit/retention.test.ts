/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test, vi } from 'vitest';
import { createRetentionAggregation } from '../../src/modules/retention/public.js';

const now = new Date(2030, 0, 2, 3).getTime();

function dependencies() {
	return {
		now: () => now,
		newId: (time?: number) => String(time ?? now),
		pastRecords: vi.fn(async () => [{ id: 'past', userIds: ['a', 'b'], data: { yesterday: 3 } }]),
		registeredUsers: vi.fn(async () => ['a']),
		activeUsers: vi.fn(async () => ['b']),
		insert: vi.fn(async (_row: unknown) => {}),
		update: vi.fn(async (_id: string, _change: unknown) => {}),
		isDuplicate: (error: unknown) => error === 'duplicate',
		report: vi.fn(),
	};
}

test('local date key, strict read thresholds, counts and non-mutating historical merge', async () => {
	const ports = dependencies(), aggregation = createRetentionAggregation(ports);
	await aggregation.process(); await aggregation.idle();
	expect(ports.pastRecords).toHaveBeenCalledWith(new Date(now - 31 * 86400000));
	expect(ports.registeredUsers).toHaveBeenCalledWith(String(now - 86400000));
	expect(ports.activeUsers).toHaveBeenCalledWith(new Date(now - 86400000));
	expect(ports.insert).toHaveBeenCalledWith({ id: String(now), createdAt: new Date(now), updatedAt: new Date(now), dateKey: '2030-1-2', userIds: ['a'], usersCount: 1 });
	expect(ports.update).toHaveBeenCalledWith('past', { updatedAt: new Date(now), data: { yesterday: 3, '2030-1-2': 1 } });
	expect((await ports.pastRecords())[0].data).toEqual({ yesterday: 3 });
});
test('duplicate date skips historical updates and active read; other insert failure fails', async () => {
	const ports = dependencies(); ports.insert.mockRejectedValueOnce('duplicate');
	await createRetentionAggregation(ports).process();
	expect(ports.activeUsers).not.toHaveBeenCalled(); expect(ports.update).not.toHaveBeenCalled();
	ports.insert.mockRejectedValueOnce(Error('DB')); await expect(createRetentionAggregation(ports).process()).rejects.toThrow('DB');
});
test('job completes before historical writes, drain owns them and reports their failure', async () => {
	const ports = dependencies(); let reject!: (error: Error) => void;
	ports.update.mockImplementation(() => new Promise<void>((_resolve, fail) => {
		reject = fail;
	}));
	const aggregation = createRetentionAggregation(ports); await aggregation.process();
	let drained = false; const drain = aggregation.idle().then(() => {
		drained = true;
	});
	await Promise.resolve(); expect(drained).toBe(false);
	reject(Error('background')); await drain; expect(ports.report).toHaveBeenCalledWith(expect.objectContaining({ message: 'background' }));
});
test.each([['UTC', '2026-11-24'], ['Asia/Tokyo', '2026-11-25']])('date key follows explicit process timezone %s', async (timezone, key) => {
	const previous = process.env.TZ;
	process.env.TZ = timezone;
	try {
		const ports = dependencies(); ports.now = () => Date.parse('2026-11-24T16:00:00Z');
		const aggregate = createRetentionAggregation(ports); await aggregate.process(); await aggregate.idle();
		expect(ports.insert).toHaveBeenCalledWith(expect.objectContaining({ dateKey: key }));
	} finally {
		if (previous === undefined) {
			delete process.env.TZ;
		} else {
			process.env.TZ = previous;
		}
	}
});
test('active read failure after the committed cohort is not repaired by same-day retry', async () => {
	const ports = dependencies(); ports.activeUsers.mockRejectedValueOnce(Error('active-read'));
	const aggregate = createRetentionAggregation(ports);
	await expect(aggregate.process()).rejects.toThrow('active-read');
	ports.insert.mockRejectedValueOnce('duplicate');
	await aggregate.process();
	expect(ports.activeUsers).toHaveBeenCalledTimes(1); expect(ports.update).not.toHaveBeenCalled();
});
