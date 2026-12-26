/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { UnrecoverableError } from 'bullmq';
import { expect, test, vi } from 'vitest';
import { createDailyCleanup } from '../../../src/modules/maintenance/public.js';
import { createDailyCleanupSource } from '../../helpers/daily-cleanup-source.js';
import { createDailyCleanupProcessor } from '../../../src/platform/job-queue/daily-cleanup.js';
import { createLogger } from '../../../src/platform/logger.js';
const deferred = () => {
	let resolve!: () => void;
	const promise = new Promise<void>(done => {
		resolve = done;
	});
	return { promise, resolve };
};
for (const [name, create] of [['upstream', createDailyCleanupSource], ['backend-next', createDailyCleanup]] as const) {
	test(`${name}: job awaits roles while background work remains owned through drain`, async () => {
		const ip = deferred(), antenna = deferred(), role = deferred(), game = deferred();
		const started: string[] = [];
		const cleanup = create({
			now: () => 2000000000000, deactivateAntennaThreshold: 100,
			deleteOldIps: async () => {
				started.push('ip');
				await ip.promise;
			},
			deactivateAntennas: async () => {
				started.push('antenna');
				await antenna.promise;
			},
			expiredRoleAssignmentIds: async () => {
				started.push('read');
				return ['expired'];
			},
			deleteRoleAssignments: async () => {
				started.push('role');
				await role.promise;
			},
			deleteUnstartedGames: async () => {
				started.push('game');
				await game.promise;
			}, report: vi.fn(),
		});
		let done = false;
		const work = cleanup.process().then(() => {
			done = true;
		});
		await vi.waitFor(() => expect(started).toEqual(['ip', 'antenna', 'read', 'role']));
		expect(done).toBe(false);
		role.resolve();
		await work;
		expect(started.at(-1)).toBe('game');
		let drained = false;
		const drain = cleanup.idle().then(() => {
			drained = true;
		});
		await Promise.resolve();
		expect(drained).toBe(false);
		ip.resolve();
		antenna.resolve();
		game.resolve();
		await drain;
		expect(drained).toBe(true);
	});
	test.each([0, -1])(`${name}: threshold %i disables antenna updates and empty roles skip deletion`, async (threshold) => {
		const antenna = vi.fn(), remove = vi.fn();
		const cleanup = create({ now: Date.now, deactivateAntennaThreshold: threshold, deleteOldIps: async () => { }, deactivateAntennas: antenna,
			expiredRoleAssignmentIds: async () => [], deleteRoleAssignments: remove, deleteUnstartedGames: async () => { }, report: vi.fn() });
		await cleanup.process();
		await cleanup.idle();
		expect(antenna).not.toHaveBeenCalled();
		expect(remove).not.toHaveBeenCalled();
	});
	test(`${name}: role failure fails job before games; background failures are reported and drain completes`, async () => {
		const game = vi.fn(), report = vi.fn();
		const cleanup = create({ now: Date.now, deactivateAntennaThreshold: 1, deleteOldIps: async () => {
				throw Error('IP');
			}, deactivateAntennas: async () => {
				throw Error('antenna');
			},
			expiredRoleAssignmentIds: async () => ['expired'], deleteRoleAssignments: async () => {
				throw Error('roles');
			}, deleteUnstartedGames: game, report });
		await expect(cleanup.process()).rejects.toThrow('roles');
		await cleanup.idle();
		expect(game).not.toHaveBeenCalled();
		expect(report).toHaveBeenCalledTimes(2);
	});
}
for (const [name, create] of [['upstream', createDailyCleanupSource], ['backend-next', createDailyCleanup]] as const) {
	test(`${name}: game deletion failure remains non-awaited and is observed by drain`, async () => {
		const report = vi.fn();
		const cleanup = create({
			now: Date.now, deactivateAntennaThreshold: 0,
			deleteOldIps: async () => {}, deactivateAntennas: async () => {},
			expiredRoleAssignmentIds: async () => [], deleteRoleAssignments: async () => {},
			deleteUnstartedGames: async () => {
				throw Error('game');
			}, report,
		});
		await cleanup.process();
		await cleanup.idle();
		expect(report).toHaveBeenCalledOnce();
	});
}

test.each([{}, { schemaVersion: 1 }])('clean accepts supported payload %j', async (payload) => {
	const clean = vi.fn(async () => { });
	await createDailyCleanupProcessor(clean, createLogger('test', () => { }))(payload, { jobName: 'clean', jobId: 'c', attempt: 1, timestamp: new Date() });
	expect(clean).toHaveBeenCalledOnce();
});
test.each([null, [], { schemaVersion: 2 }, { schemaVersion: 1, extra: true }])('clean rejects unknown payload before effects %j', async (payload) => {
	const clean = vi.fn(async () => { });
	await expect(createDailyCleanupProcessor(clean, createLogger('test', () => { }))(payload as never, { jobName: 'clean', jobId: 'c', attempt: 1, timestamp: new Date() })).rejects.toEqual(new UnrecoverableError('INVALID_JOB_PAYLOAD'));
	expect(clean).not.toHaveBeenCalled();
});
