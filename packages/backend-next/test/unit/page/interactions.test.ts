/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test, vi } from 'vitest';
import { createAccessRequest } from '../../../src/modules/access/public.js';
import { createPageInteractions } from '../../../src/modules/page/interactions.js';
import type { PageInteractionPorts } from '../../../src/modules/page/interactions.js';
const access = () => createAccessRequest({ requireCredential: true }, { userId: 'bob', native: true });

function setup() {
	const ports: PageInteractionPorts = {
		readActor: vi.fn().mockResolvedValue({ isSuspended: false, isModerator: false, isAdministrator: false, movedToUri: null }),
		findPageOwner: vi.fn().mockResolvedValue({ id: 'page', userId: 'alice' }),
		findLike: vi.fn().mockResolvedValue(null), insertLike: vi.fn().mockResolvedValue(undefined), deleteLike: vi.fn().mockResolvedValue(undefined),
		changeCount: vi.fn().mockResolvedValue(undefined), countFailed: vi.fn(), newId: () => 'like',
	};
	return { ports, service: createPageInteractions(ports) };
}

test('like saves the row before starting count without awaiting it', async () => {
	const { ports, service } = setup();
	let release!: () => void;
	vi.mocked(ports.changeCount).mockImplementation(() => new Promise(resolve => {
		release = resolve;
	}));
	await service.execute('like', access(), { pageId: 'page' });
	expect(ports.insertLike).toHaveBeenCalledWith({ id: 'like', pageId: 'page', userId: 'bob' });
	expect(ports.changeCount).toHaveBeenCalledWith('page', 1);
	release(); await service.idle();
});
test.each([['like', 'ALREADY_LIKED'], ['unlike', 'NOT_LIKED']] as const)('%s rejects repeated operation with fixed error', async (operation, code) => {
	const { ports, service } = setup();
	vi.mocked(ports.findLike).mockResolvedValue(operation === 'like' ? { id: 'like' } : null);
	await expect(service.execute(operation, access(), { pageId: 'page' })).rejects.toMatchObject({ code });
	expect(ports.changeCount).not.toHaveBeenCalled();
});
test('failed count remains a successful operation and drains diagnostics', async () => {
	const { ports, service } = setup();
	vi.mocked(ports.changeCount).mockRejectedValue(Error('count failed'));
	await service.execute('like', access(), { pageId: 'page' }); await service.idle();
	expect(ports.countFailed).toHaveBeenCalled();
});
test('failed row insert never changes count', async () => {
	const { ports, service } = setup();
	vi.mocked(ports.insertLike).mockRejectedValue(Error('insert failed'));
	await expect(service.execute('like', access(), { pageId: 'page' })).rejects.toThrow('insert failed');
	expect(ports.changeCount).not.toHaveBeenCalled();
});

test('a throwing diagnostic cannot reject an already successful counter update lifecycle', async () => {
	const { ports, service } = setup();
	vi.mocked(ports.changeCount).mockRejectedValue(Error('count failed'));
	vi.mocked(ports.countFailed).mockImplementation(() => {
		throw Error('logger failed');
	});
	await service.execute('like', access(), { pageId: 'page' });
	await expect(service.idle()).resolves.toBeUndefined();
});
