/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { createPageReader } from '../../../src/modules/page/read.js';
import { createAccessRequest } from '../../../src/modules/access/public.js';
import type { PageRow, PagePorts } from '../../../src/modules/page/read.js';
const row: PageRow = { id: 'page', userId: 'owner', updatedAt: new Date(0), content: [], variables: [], title: 'Title', name: 'name', summary: null, hideTitleWhenPinned: false, alignCenter: true, font: 'serif', script: '', eyeCatchingImageId: null, likedCount: 4 };

function fixture(page = row) {
	const ports: PagePorts = {
		findPage: async () => structuredClone(page),
		load: async (_page, _ids, viewerId) => ({ user: { id: 'owner' }, attachedFiles: [], eyeCatchingImage: null, ...(viewerId ? { isLiked: true } : {}) }),
		createdAtFromId: () => 0,
	};
	return { ports, reader: createPageReader(ports) };
}

test('packs preloaded materials with duplicate nested attachment requests and guest like omission', async () => {
	const page = { ...row, content: [{ type: 'image', fileId: 'one', children: [{ type: 'image', fileId: 'one' }] }] };
	const f = fixture(page); let requested: readonly (string | null | undefined)[] = [];
	f.ports.load = async (_page, ids) => {
		requested = ids; return { user: { id: 'owner' }, attachedFiles: [{ id: 'one' }, { id: 'one' }], eyeCatchingImage: null };
	};
	const result = await f.reader.show(createAccessRequest({}, null), { pageId: 'page' }, 0);
	expect(requested).toEqual(['one', 'one']);
	expect(result).toMatchObject({ id: 'page', createdAt: '1970-01-01T00:00:00.000Z', attachedFiles: [{ id: 'one' }, { id: 'one' }] });
	expect(result).not.toHaveProperty('isLiked');
});
test('material failure is returned and no page returns fixed error', async () => {
	const f = fixture();
	f.ports.load = async () => {
		throw Error('eye catch missing');
	};
	await expect(f.reader.show(createAccessRequest({}, null), { pageId: 'page' }, 0)).rejects.toThrow('eye catch missing');
	f.ports.findPage = async () => null;
	await expect(f.reader.show(createAccessRequest({}, null), { name: 'x', username: 'OWNER' }, 0)).rejects.toMatchObject({ code: 'NO_SUCH_PAGE', id: '222120c0-3ead-4528-811b-b96f233388d7' });
});
test('a malformed block fails the display', async () => {
	const f = fixture({ ...row, content: [{ type: 'section', children: [null] as never }] });
	await expect(f.reader.show(createAccessRequest({}, null), { pageId: 'page' }, 0)).rejects.toThrow(TypeError);
});
test('packs multiple pages with viewer state in the given order', async () => {
	const f = fixture();
	const results = await f.reader.packMany([{ ...row, content: [{ type: 'textInput', inputType: 'text' }] }, { ...row, id: 'second' }], 'viewer', 0);
	expect(results.map(page => ({ id: page.id, liked: page.isLiked, content: page.content }))).toEqual([
		{ id: 'page', liked: true, content: [{ type: 'textInput', inputType: 'text' }] }, { id: 'second', liked: true, content: [] },
	]);
});
