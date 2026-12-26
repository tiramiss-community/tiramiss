/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { compileInput } from '../access/public.js';
import type { AccessRequest } from '../access/public.js';
export interface PageBlock extends Record<string, unknown> { children?: PageBlock[] }
export interface PageRow {
	id: string; userId: string; updatedAt: Date; content: PageBlock[]; variables: Record<string, unknown>[];
	title: string; name: string; summary: string | null; hideTitleWhenPinned: boolean; alignCenter: boolean;
	font: 'serif' | 'sans-serif'; script: string; eyeCatchingImageId: string | null; likedCount: number;
}
export interface PageMaterials {
	user: Record<string, unknown>; attachedFiles: Record<string, unknown>[]; eyeCatchingImage: Record<string, unknown> | null; isLiked?: boolean;
}
export type PageQuery = { pageId: string | null } | { name: string; username: string };
export interface PagePorts {
	findPage(query: PageQuery): Promise<PageRow | null>;
	load(page: PageRow, attachmentIds: readonly (string | null | undefined)[], viewerId: string | null, now: number): Promise<PageMaterials>;
	createdAtFromId(id: string): number;
}
export class PageMissing extends Error {
	readonly code = 'NO_SUCH_PAGE';
	readonly id = '222120c0-3ead-4528-811b-b96f233388d7';
	constructor() {
		super('No such page.');
	}
}
const input = compileInput<PageQuery>({
	anyOf: [
		{ type: 'object', properties: { pageId: { type: 'string', format: 'misskey:id' } }, required: ['pageId'] },
		{ type: 'object', properties: { name: { type: 'string' }, username: { type: 'string' } }, required: ['name', 'username'] },
	]
});
export function pageAttachmentIds(content: readonly PageBlock[]): (string | null | undefined)[] {
	const ids: (string | null | undefined)[] = [];

	function collect(blocks: readonly PageBlock[]) {
		for (const block of blocks) {
			if (block.type === 'image') {
				ids.push(block.fileId as string | null | undefined);
			}
			if (block.children) {
				collect(block.children);
			}
		}
	}

	collect(content);
	return ids;
}
export function renderPage(page: PageRow, content: PageBlock[], materials: PageMaterials, createdAtFromId: PagePorts['createdAtFromId']) {
	return {
		id: page.id, createdAt: new Date(createdAtFromId(page.id)).toISOString(), updatedAt: page.updatedAt.toISOString(),
		userId: page.userId, user: materials.user, content, variables: page.variables, title: page.title, name: page.name,
		summary: page.summary, hideTitleWhenPinned: page.hideTitleWhenPinned, alignCenter: page.alignCenter, font: page.font, script: page.script,
		eyeCatchingImageId: page.eyeCatchingImageId, eyeCatchingImage: materials.eyeCatchingImage,
		attachedFiles: materials.attachedFiles, likedCount: page.likedCount, ...('isLiked' in materials ? { isLiked: materials.isLiked } : {}),
	};
}
export function createPageReader(ports: PagePorts) {
	async function pack(page: PageRow, viewerId: string | null, now: number) {
		const materials = await ports.load(page, pageAttachmentIds(page.content), viewerId, now);
		return renderPage(page, page.content, materials, ports.createdAtFromId);
	}

	return {
		pack,
		packMany: (pages: readonly PageRow[], viewerId: string | null, now: number) => Promise.all(pages.map(page => pack(page, viewerId, now))),
		async show(access: AccessRequest, value: unknown, now: number) {
			const query = input(value);
			const page = await ports.findPage(query);
			if (!page) {
				throw new PageMissing();
			}
			return pack(page, access.credential?.userId ?? null, now);
		},
	};
}
