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

test.each([{ initial: [], kind: 'empty' }, { initial: [row(true)], kind: 'populated' }])('a $kind cache expires from the start of the load without sliding on reads', async ({ initial }) => {
	let time = 0;
	let complete!: (rows: MiSystemWebhook[]) => void;
	const firstRead = new Promise<MiSystemWebhook[]>(resolve => {
		complete = resolve;
	});
	const latest = [row(true), { ...row(true), id: 'newhook' }];
	const readActive = vi.fn<() => Promise<MiSystemWebhook[]>>().mockReturnValueOnce(firstRead).mockResolvedValue(latest);
	const cache = createSystemWebhookCache({
		clock: () => time,
		readActive,
		events: { available: () => true, register: () => () => {} },
	});

	const pending = cache.readActive();
	time = 20_000;
	complete(initial);
	await expect(pending).resolves.toEqual(initial);
	time = 29_999;
	await expect(cache.readActive()).resolves.toEqual(initial);
	expect(readActive).toHaveBeenCalledTimes(1);
	time = 30_000;
	await expect(cache.readActive()).resolves.toEqual(latest);
	expect(readActive).toHaveBeenCalledTimes(2);
	await cache.close();
});

test('a database load that outlasts the TTL can answer its request and is never reused', async () => {
	let time = 0;
	const refreshed = [row(true)];
	const readActive = vi.fn<() => Promise<MiSystemWebhook[]>>().mockImplementationOnce(async () => {
		time = 30_001;
		return [];
	}).mockResolvedValue(refreshed);
	const cache = createSystemWebhookCache({
		clock: () => time,
		readActive,
		events: { available: () => true, register: () => () => {} },
	});
	await expect(cache.readActive()).resolves.toEqual([]);
	await expect(cache.readActive()).resolves.toEqual(refreshed);
	expect(readActive).toHaveBeenCalledTimes(2);
	await cache.close();
});
