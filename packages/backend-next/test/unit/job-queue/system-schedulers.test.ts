/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test, vi } from 'vitest';
import { cleanObsoleteSystemSchedulers } from '../../../src/platform/job-queue/system-schedulers.js';

import observations from '../../../../../docs/superpowers/compatibility/chart-schedulers/source-observations.json' with { type: 'json' };

test('cleanup uses scheduler keys rather than job names and preserves all pinned schedules', async () => {
	const removeJobScheduler = vi.fn(async () => true);
	await cleanObsoleteSystemSchedulers({
		getJobSchedulers: async () => observations.fixture as never,
		removeJobScheduler,
	});
	expect(removeJobScheduler.mock.calls).toEqual(observations.removed.map(key => [key]));
});

test('scheduler census failure is propagated without deleting anything', async () => {
	const failure = Error('census unavailable');
	const removeJobScheduler = vi.fn();
	await expect(cleanObsoleteSystemSchedulers({
		getJobSchedulers: async () => {
			throw failure;
		},
		removeJobScheduler,
	})).rejects.toBe(failure);
	expect(removeJobScheduler).not.toHaveBeenCalled();
});

test('cleanup awaits removal and stops before later keys when removal fails', async () => {
	const failure = Error('remove unavailable');
	let rejectRemoval!: (error: Error) => void;
	const removal = new Promise<boolean>((_, reject) => {
		rejectRemoval = reject;
	});
	const removeJobScheduler = vi.fn(() => removal);
	const result = cleanObsoleteSystemSchedulers({
		getJobSchedulers: async () => [{ key: 'old-first' }, { key: 'old-second' }] as never,
		removeJobScheduler,
	});
	const rejected = expect(result).rejects.toBe(failure);
	await vi.waitFor(() => expect(removeJobScheduler).toHaveBeenCalledOnce());
	rejectRemoval(failure);
	await rejected;
	expect(removeJobScheduler.mock.calls).toEqual([['old-first']]);
});
