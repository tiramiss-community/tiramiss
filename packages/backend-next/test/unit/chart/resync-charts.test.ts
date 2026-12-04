/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test, vi } from 'vitest';
import observations from '../../../../../docs/superpowers/compatibility/chart-resync/source-observations.json' with { type: 'json' };
import { createChartResync, createUsersCharts } from '../../../src/modules/chart/public.js';

test('resync leaves Drive untouched and writes notes before reading users, overwriting only current totals', async () => {
	const events: string[] = [];
	const save = vi.fn(async ({ series }) => {
		events.push(`save:${series}`);
	});
	const store = { save, read: vi.fn() };
	const users = createUsersCharts(store, () => 1234, async () => {
		events.push('read:users');
		return { local: 5, remote: 6 };
	});
	const resync = createChartResync(store, () => 1234, async () => {
		events.push('read:notes');
		return { local: 3, remote: 4 };
	}, users.resync);
	await resync();
	expect(events).toEqual(['read:notes', 'save:notes', 'read:users', 'save:users']);
	expect(save.mock.calls.map(([input]) => input)).toEqual([
		{ series: 'notes', group: null, diff: {}, absolute: { 'local.total': 3, 'remote.total': 4 }, now: 1234 },
		{ series: 'users', group: null, diff: {}, absolute: { 'local.total': 5, 'remote.total': 6 }, now: 1234 },
	]);
});

test.each(['read', 'save'])('a failed Notes %s rejects and does not start Users', async (phase) => {
	const failure = new Error('notes failed');
	const users = vi.fn(async () => { });
	const save = vi.fn(async () => {
		if (phase === 'save') {
			throw failure;
		}
	});
	const resync = createChartResync({ save, read: vi.fn() }, Date.now, async () => {
		if (phase === 'read') {
			throw failure;
		}
		return { local: 1, remote: 2 };
	}, users);
	await expect(resync()).rejects.toBe(failure);
	expect(users).not.toHaveBeenCalled();
});

for (const item of observations.counts) {
	test(`matches pinned current totals ${item.id}`, async () => {
		const save = vi.fn();
		const read = async () => ({ local: item.values[0], remote: item.values[1] });
		const store = { save, read: vi.fn() };
		const users = createUsersCharts(store, () => 1234, read);
		await createChartResync(store, () => 1234, read, users.resync)();
		expect(save.mock.calls.find(([input]) => input.series === item.series)?.[0].absolute).toEqual(item.expected);
	});
}

for (const item of observations.cases.filter(item => item.fail !== 'drive')) {
	test(`sequential resync and failure boundary match pinned processor ${item.id}`, async () => {
		const events: string[] = [];
		const operation = async (series: string) => {
			events.push(series);
			if (item.fail === series) {
				throw Error(`${series} failed`);
			}
		};
		const resync = createChartResync({ save: vi.fn(), read: vi.fn() }, Date.now, async () => {
			await operation('notes');
			return { local: 1, remote: 2 };
		}, () => operation('users'));
		let error: string | null = null;
		try {
			await resync();
		} catch (failure) {
			error = (failure as Error).message;
		}
		expect(events).toEqual(item.events.filter(series => series !== 'drive'));
		expect(error).toEqual(item.error);
	});
}
