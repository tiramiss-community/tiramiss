/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test, vi } from 'vitest';
import { createAccessRequest } from '../../../src/modules/access/public.js';
import { createPageLists } from '../../../src/modules/page/lists.js';
import type { PageListPorts } from '../../../src/modules/page/lists.js';

function setup() {
	const ports: PageListPorts = {
		readActor: vi.fn().mockResolvedValue({ isSuspended: false, isModerator: false, isAdministrator: false }),
		listPages: vi.fn().mockResolvedValue([]), listLikes: vi.fn().mockResolvedValue([]), packMany: vi.fn().mockResolvedValue([]), idFromDate: date => `date${date}`,
	};
	return { ports, service: createPageLists(ports) };
}

test.each(['i/pages', 'i/page-likes'] as const)('%s always selects authenticated owner despite additional userId', async operation => {
	const { ports, service } = setup();
	await service.execute(operation, createAccessRequest({ requireCredential: true }, { native: true, userId: 'bob' }), { userId: 'alice' }, 0);
	if (operation === 'i/pages') {
		expect(ports.listPages).toHaveBeenCalledWith(expect.objectContaining({ userId: 'bob', publicOnly: false, limit: 10 }));
		expect(ports.packMany).toHaveBeenCalledWith([], null, 0);
	} else {
		expect(ports.listLikes).toHaveBeenCalledWith('bob', 10, { order: 'DESC' });
		expect(ports.packMany).toHaveBeenCalledWith([], 'bob', 0);
	}
});
test('featured ignores extra paging fields and packs with viewer', async () => {
	const { ports, service } = setup();
	await service.execute('pages/featured', createAccessRequest({}, { native: true, userId: 'bob' }), { limit: 0, untilId: 'bad-id' }, 123);
	expect(ports.listPages).toHaveBeenCalledWith({ featured: true, publicOnly: true, limit: 10, pagination: { order: 'DESC' } });
	expect(ports.packMany).toHaveBeenCalledWith([], 'bob', 123);
});
