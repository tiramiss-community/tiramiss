/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { In, IsNull } from 'typeorm';
import { MiPage, MiPageLike, MiUser, MiEmoji, MiDriveFile } from 'backend-upstream/entities';
import { renderDriveFile } from '../../modules/drive/files-public.js';
import { createDriveFileStore } from './drive-files.js';
import { readMeta } from './meta.js';
import { readNoteAuthors } from './note-authors.js';
import type { EntityManager } from 'typeorm';
import type { Logger } from '../../application/logger.js';
import type { PageBlock, PageRow, PagePorts, PageListPorts, PageInteractionPorts } from '../../modules/page/public.js';
import type { DriveFileFacts, DriveFileMediaOptions } from '../../modules/drive/files-public.js';
export function toPageRow(page: MiPage): PageRow {
	return {
		id: page.id, userId: page.userId, updatedAt: page.updatedAt, content: structuredClone(page.content), variables: structuredClone(page.variables),
		title: page.title, name: page.name, summary: page.summary, hideTitleWhenPinned: page.hideTitleWhenPinned,
		alignCenter: page.alignCenter, font: page.font, script: page.script, eyeCatchingImageId: page.eyeCatchingImageId, likedCount: page.likedCount,
	};
}

function isPageBlock(value: unknown): value is PageBlock {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function migrateInputDefault(value: unknown): unknown {
	try {
		return parseInt(String(value), 10);
	} catch {
		// A JSON object can shadow toString with a non-function, and a save accepts such a block.
		return value;
	}
}

export function migratePageContent(original: PageBlock[]): { content: PageBlock[]; migrated: boolean } {
	if (!Array.isArray(original)) {
		return { content: original, migrated: false };
	}

	// Copying the whole content would fail on nesting that only a default lost in the conversion contains.
	const content = [...original];
	const pending: unknown[][] = [content];
	let migrated = false;

	for (let blocks = pending.pop(); blocks !== undefined; blocks = pending.pop()) {
		for (const [index, value] of blocks.entries()) {
			if (!isPageBlock(value)) {
				continue;
			}
			const block = { ...value };
			blocks[index] = block;
			if (block.type === 'input') {
				if (block.inputType === 'text') {
					block.type = 'textInput';
				}
				if (block.inputType === 'number') {
					block.type = 'numberInput';
					if (block.default) {
						block.default = migrateInputDefault(block.default);
					}
				}
				migrated = true;
			}
			if (Array.isArray(block.children)) {
				block.children = [...block.children];
				pending.push(block.children);
			}
		}
	}

	return { content, migrated };
}

export function createPageStore(manager: EntityManager, logger: Logger, media: DriveFileMediaOptions): PagePorts & Omit<PageInteractionPorts, 'newId' | 'countFailed'> & Omit<PageListPorts, 'packMany' | 'idFromDate'> {
	const pages = manager.getRepository(MiPage);
	const files = createDriveFileStore(manager, media);
	const attachmentFacts = (file: MiDriveFile): DriveFileFacts => ({
		id: file.id, userId: file.userId, folderId: file.folderId, name: file.name, type: file.type, md5: file.md5, size: file.size,
		isSensitive: file.isSensitive, blurhash: file.blurhash, properties: structuredClone(file.properties), thumbnailUrl: file.thumbnailUrl,
		comment: file.comment, uri: file.uri, userHost: file.userHost, isLink: file.isLink,
		webpublicAccessKey: file.webpublicAccessKey, webpublicUrl: file.webpublicUrl, url: file.url,
	});

	async function migrateStoredPages(stored: readonly MiPage[]): Promise<PageRow[]> {
		const migrations = stored.map(page => ({ page, row: toPageRow(page), ...migratePageContent(page.content) }));
		await Promise.all(migrations.filter(({ migrated }) => migrated).map(async ({ page, content }) => {
			try {
				// TypeORM's deep partial type cannot represent arbitrary JSONB block values.
				await pages.createQueryBuilder().update().set({ content: () => 'CAST(:content AS jsonb)' })
					.where('id = :id', { id: page.id })
					// Comparing as text would never match: PostgreSQL spaces the text of jsonb differently from JSON.stringify.
					.andWhere('content = CAST(:storedContent AS jsonb)')
					.setParameters({ content: JSON.stringify(content), storedContent: JSON.stringify(page.content) }).execute();
			} catch (error) {
				logger.error('page.content-write-failed', { error, pageId: page.id });
			}
		}));
		return migrations.map(({ row, content }) => ({ ...row, content }));
	}

	return {
		createdAtFromId: media.createdAtFromId,
		async readActor(id) {
			const user = await manager.getRepository(MiUser).findOneByOrFail({ id });
			return { isSuspended: user.isSuspended, isModerator: false, isAdministrator: false, movedToUri: user.movedToUri };
		},
		async findPageOwner(pageId) {
			const page = await pages.findOne({ where: { id: pageId }, select: { id: true, userId: true } });
			return page && { id: page.id, userId: page.userId };
		},
		findLike: (pageId, userId) => manager.getRepository(MiPageLike).findOneBy({ pageId, userId }),
		async insertLike(like) {
			await manager.getRepository(MiPageLike).insert(like);
		},
		async deleteLike(id) {
			await manager.getRepository(MiPageLike).delete(id);
		},
		async changeCount(id, delta) {
			await pages.increment({ id }, 'likedCount', delta);
		},
		async listPages(query) {
			const builder = pages.createQueryBuilder('page');
			if (query.userId) {
				builder.andWhere('page.userId = :userId', { userId: query.userId });
			}
			if (query.publicOnly) {
				builder.andWhere('page.visibility = :visibility', { visibility: 'public' });
			}
			if (query.featured) {
				builder.andWhere('page.likedCount > 0').orderBy('page.likedCount', 'DESC');
			} else {
				if (query.pagination.sinceId) {
					builder.andWhere('page.id > :sinceId', { sinceId: query.pagination.sinceId });
				}
				if (query.pagination.untilId) {
					builder.andWhere('page.id < :untilId', { untilId: query.pagination.untilId });
				}
				builder.orderBy('page.id', query.pagination.order);
			}
			return migrateStoredPages(await builder.limit(query.limit).getMany());
		},
		async listLikes(userId, limit, pagination) {
			const builder = manager.getRepository(MiPageLike).createQueryBuilder('like')
				.where('like.userId = :userId', { userId }).leftJoinAndSelect('like.page', 'page');
			if (pagination.sinceId) {
				builder.andWhere('like.id > :sinceId', { sinceId: pagination.sinceId });
			}
			if (pagination.untilId) {
				builder.andWhere('like.id < :untilId', { untilId: pagination.untilId });
			}
			const likes = await builder.orderBy('like.id', pagination.order).limit(limit).getMany();
			const likedPages = await migrateStoredPages(likes.map(like => like.page!));
			return likes.map((like, index) => ({ id: like.id, page: likedPages[index] }));
		},
		async findPage(query) {
			let page: MiPage | null;
			if ('pageId' in query) {
				// The pinned endpoint selects the ID branch by presence, even if anyOf admitted null through the name branch.
				page = await pages.findOneBy(query.pageId == null ? {} : { id: query.pageId });
			} else {
				const user = await manager.getRepository(MiUser).findOneBy({ host: IsNull(), usernameLower: query.username.toLowerCase() });
				page = user ? await pages.findOneBy({ userId: user.id, name: query.name }) : null;
			}
			return page ? (await migrateStoredPages([page]))[0] : null;
		},
		async load(page, attachmentIds, viewerId, now) {
			const meta = await readMeta(manager);
			const owner = await manager.getRepository(MiUser).findOneByOrFail({ id: page.userId });
			const emojis = owner.host && owner.emojis.length ? await manager.getRepository(MiEmoji).findBy({ host: owner.host, name: In(owner.emojis) }) : [];
			const emojiUrls = new Map(emojis.map(e => [`${e.name}@${e.host}`, e.publicUrl || e.originalUrl]));
			const authors = await readNoteAuthors(manager, [owner.id], viewerId, meta, media, now, emojiUrls, false, [owner]);
			const user = authors.get(owner.id)!.view;
			const attachments = (await Promise.all(attachmentIds.map(async id => {
				// Match the pinned nullish-WHERE behavior locally while keeping the owner constraint.
				return manager.getRepository(MiDriveFile).findOneBy({ userId: page.userId, ...(id == null ? {} : { id }) });
			}))).filter(file => file !== null);
			const [eye] = page.eyeCatchingImageId ? await files.find({ id: page.eyeCatchingImageId }) : [];
			if (page.eyeCatchingImageId && !eye) {
				throw Error('Page eye catching image missing.');
			}
			return {
				user,
				attachedFiles: attachments.map(file => renderDriveFile(attachmentFacts(file), meta.proxyRemoteFiles, media, { nullable: true })),
				eyeCatchingImage: eye ? renderDriveFile(eye, meta.proxyRemoteFiles, media) : null,
				...(viewerId ? { isLiked: await manager.getRepository(MiPageLike).existsBy({ pageId: page.id, userId: viewerId }) } : {}),
			};
		},
	};
}
