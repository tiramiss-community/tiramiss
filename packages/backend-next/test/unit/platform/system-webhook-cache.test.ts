/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { expect, test, vi } from 'vitest';
import { createSystemWebhookCache } from '../../../src/platform/system-webhook-cache.js';
import { createPinnedSystemWebhookCache } from '../../helpers/system-webhook-source.js';
import type { MiSystemWebhook } from 'backend-upstream/entities';
import type { InternalEvent } from '../../../src/platform/internal-events.js';

function row(isActive: boolean): MiSystemWebhook {
	return { id: 'hook', isActive, updatedAt: new Date(0), latestSentAt: null, latestStatus: null, name: 'hook', on: [], url: 'fixture', secret: '' };
}

test('an in-flight cache miss retries after a disable event where the pinned cache retains the older row', async () => {
	let listener: (event: InternalEvent) => void = () => {};
	let complete!: (rows: MiSystemWebhook[]) => void;
	const oldRead = new Promise<MiSystemWebhook[]>(resolve => {
		complete = resolve; 
	});
	const readActive = vi.fn<() => Promise<MiSystemWebhook[]>>().mockReturnValueOnce(oldRead).mockResolvedValue([]);
	const pinned = createPinnedSystemWebhookCache(() => oldRead);
	const cache = createSystemWebhookCache({
		readActive, events: {
			available: () => true,
			register(handlers) {
				listener = event => {
					void handlers.onInternal?.(event); 
				};
				return () => {};
			},
		},
	});
	const original = pinned.readActive();
	const actual = cache.readActive();
	const type = 'systemWebhookUpdated';
	await pinned.receive(type, row(false));
	listener({ type, body: { ...row(false) } });
	complete([row(true)]);
	await expect(original).resolves.toEqual([row(true)]);
	await expect(actual).resolves.toEqual([]);
	expect(readActive).toHaveBeenCalledTimes(2);
	await expect(cache.readActive()).resolves.toEqual([]);
	expect(readActive).toHaveBeenCalledTimes(2);
	await cache.close();
});
