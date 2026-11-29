/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test, vi } from 'vitest';
import { createAccessRequest } from '../../../src/modules/access/public.js';
import { createAdAdmin } from '../../../src/modules/ad/admin.js';

const attributes = { url: 'x', imageUrl: 'y', memo: '', place: 'arbitrary', priority: '', ratio: -1, expiresAt: 1000, startsAt: -1000, dayOfWeek: 999 };

function fixture() {
	const row = { ...attributes, id: 'ad', expiresAt: new Date(1000), startsAt: new Date(-1000), isSensitive: false };
	const ports = {
		readActor: vi.fn(async () => ({ isSuspended: false, isModerator: true, isAdministrator: false })),
		insert: vi.fn(async () => row), find: vi.fn(async () => row), update: vi.fn(async () => row), delete: vi.fn(async () => {}),
		list: vi.fn(async () => [row]), audit: vi.fn(), newId: () => 'ad',
	};
	const access = () => createAccessRequest({ requireCredential: true, requireModerator: true, kind: 'write:admin:ad' }, { userId: 'actor', native: true });
	return { ports, app: createAdAdmin(ports), access };
}

test('creation accepts pinned unrestricted attributes, stores dates and logs saved defaults', async () => {
	const { app, ports, access } = fixture();
	await expect(app.create(access(), attributes, 100)).resolves.toMatchObject({ startsAt: '1969-12-31T23:59:59.000Z', isSensitive: false });
	expect(ports.insert).toHaveBeenCalledWith({ ...attributes, id: 'ad', isSensitive: undefined, expiresAt: new Date(1000), startsAt: new Date(-1000) });
	expect(ports.audit).toHaveBeenCalledWith(expect.objectContaining({ type: 'createAd', info: { adId: 'ad', ad: await ports.insert.mock.results[0].value } }));
});

test('partial update preserves timestamp zero truthiness while retaining false and zero attributes', async () => {
	const { app, ports, access } = fixture();
	await app.update(access(), { id: 'ad', expiresAt: 0, startsAt: -1, ratio: 0, isSensitive: false }, 100);
	expect(ports.update).toHaveBeenCalledWith('ad', { startsAt: new Date(-1), ratio: 0, isSensitive: false });
	expect(ports.audit).toHaveBeenCalledWith(expect.objectContaining({ type: 'updateAd', info: { adId: 'ad', before: await ports.find.mock.results[0].value, after: await ports.update.mock.results[0].value } }));
});

test('list applies defaults and preserves publishing null and cursor input', async () => {
	const { app, ports, access } = fixture();
	await app.list(access(), { sinceDate: 0, untilId: 'bound' }, 100);
	expect(ports.list).toHaveBeenCalledWith({ limit: 10, publishing: null, sinceDate: 0, untilId: 'bound' }, 100);
});

for (const operation of ['update', 'delete'] as const) {
	test(`${operation} absent advertisement has no audit`, async () => {
		const { app, ports, access } = fixture();
		ports.find.mockResolvedValue(null as never);
		await expect(app[operation](access(), { id: 'absent' }, 100)).rejects.toMatchObject({ name: 'AdNotFound' });
		expect(ports.audit).not.toHaveBeenCalled();
	});
}

test('authorization and input failures never reach storage', async () => {
	const { app, ports, access } = fixture();
	ports.readActor.mockResolvedValue({ isSuspended: false, isModerator: false, isAdministrator: false });
	await expect(app.create(access(), {}, 100)).rejects.toMatchObject({ reason: 'MODERATOR_REQUIRED' });
	ports.readActor.mockResolvedValue({ isSuspended: false, isModerator: true, isAdministrator: false });
	await expect(app.create(access(), { ...attributes, ratio: 1.2 }, 100)).rejects.toMatchObject({ message: 'Invalid param.' });
	expect(ports.insert).not.toHaveBeenCalled();
});

test('failed database mutation does not record a successful operation', async () => {
	const { app, ports, access } = fixture();
	ports.delete.mockRejectedValue(new Error('db failed'));
	await expect(app.delete(access(), { id: 'ad' }, 100)).rejects.toThrow('db failed');
	expect(ports.audit).not.toHaveBeenCalled();
});
