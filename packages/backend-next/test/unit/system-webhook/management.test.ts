/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { expect, test, vi } from 'vitest';
import { createAccessRequest } from '../../../src/modules/access/public.js';
import { createSystemWebhookManagement } from '../../../src/modules/system-webhook/public.js';
import type { SystemWebhook, SystemWebhookWrites } from '../../../src/modules/system-webhook/public.js';

test('an earlier request delayed before obtaining the row lock records the later write time', async () => {
	const settings = { isActive: true, on: [], url: 'fixture', secret: '' };
	let row: SystemWebhook<'userCreated'> = {
		...settings, id: 'hook', name: 'original', updatedAt: new Date(0), latestSentAt: null, latestStatus: null,
	};
	let notifyWaiting!: () => void;
	const waiting = new Promise<void>(resolve => {
		notifyWaiting = resolve;
	});
	let release!: () => void;
	const blocked = new Promise<void>(resolve => {
		release = resolve;
	});
	let time = 2000;
	const clock = vi.fn(() => time);
	const audit = vi.fn();
	const lock = vi.fn()
		.mockImplementationOnce(async () => {
			notifyWaiting();
			await blocked;
			return row;
		})
		.mockImplementation(async () => row);
	const store: SystemWebhookWrites<'userCreated'> = {
		lock,
		async update(id, values, updatedAt) {
			row = { ...row, ...values, id, updatedAt };
			return row;
		},
		insert: vi.fn(), delete: vi.fn(),
	};
	const management = createSystemWebhookManagement({
		eventTypes: ['userCreated'], find: vi.fn(), list: vi.fn(), newId: vi.fn(), audit, clock,
		publish: () => {
			time++;
		},
		readActor: async () => ({ isSuspended: false, isModerator: true, isAdministrator: false }),
		writes: { run: work => work(store) },
	});
	const access = () => createAccessRequest({ requireModerator: true }, { userId: 'moderator', native: true });
	const early = management.update(access(), { ...settings, id: row.id, name: 'early request' }, 1000);
	await waiting;
	expect(clock).not.toHaveBeenCalled();
	const late = await management.update(access(), { ...settings, id: row.id, name: 'late request' }, 1500);
	expect(late.updatedAt).toBe(new Date(2000).toISOString());
	time = 3000;
	release();
	expect(await early).toMatchObject({ name: 'early request', updatedAt: new Date(3000).toISOString() });
	expect(audit.mock.calls.map(([entry]) => entry.occurredAtMs)).toEqual([2001, 3001]);
});
