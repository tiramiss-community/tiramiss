/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { AccessDenied, compileInput, requireCredential } from '../access/public.js';
import type { AccessRequest } from '../access/public.js';
import type { ModerationLogEntry } from '../audit/public.js';
import type { TransactionRunner } from '../../application/transaction.js';
import type { PageBlock, PageRow } from './read.js';

type PageFields = Pick<PageRow, 'title' | 'name' | 'summary' | 'content' | 'variables' | 'script' | 'eyeCatchingImageId' | 'font' | 'alignCenter' | 'hideTitleWhenPinned'>;
export type PageInsert = Omit<PageRow, 'likedCount'>;
export type PageChanges = Partial<PageFields> & Pick<PageRow, 'updatedAt'>;
export type PageSnapshot = PageRow & { visibility: 'public' | 'followers' | 'specified'; visibleUserIds: string[] };
type WriteOperation = 'create' | 'update' | 'delete';
export type PageRateLimitedOperation = Exclude<WriteOperation, 'delete'>;

export interface PageWriteTransaction {
	lockForUpdate(id: string): Promise<PageRow | null>;
	lockForDelete(id: string): Promise<{ page: PageRow; auditPage: PageSnapshot } | null>;
	nameExists(userId: string, name: string, exceptId: string): Promise<boolean>;
	update(id: string, changes: PageChanges): Promise<void>;
	delete(id: string): Promise<void>;
	isModerator(userId: string, now: number): Promise<boolean>;
	ownerUsername(userId: string): Promise<string>;
	appendAudit(entry: ModerationLogEntry): Promise<void>;
	changeNoteCounts(ids: readonly string[], delta: 1 | -1): Promise<void>;
}

export interface PageWritePorts {
	readActor(userId: string): Promise<{ isSuspended: boolean; movedToUri: string | null }>;
	limit(operation: PageRateLimitedOperation, userId: string, now: number): Promise<void>;
	ownsFile(userId: string, fileId: string): Promise<boolean>;
	nameExists(userId: string, name: string): Promise<boolean>;
	insert(page: PageInsert): Promise<PageRow>;
	changeNoteCounts(ids: readonly string[], delta: 1 | -1): Promise<void>;
	pack(page: PageRow, viewerId: null, now: number): Promise<unknown>;
	newId(now: number): string;
	now(): number;
	transactions: TransactionRunner<PageWriteTransaction>;
}

export type PageWriteErrorReason = 'missing' | 'denied' | 'file' | 'duplicate' | 'moved' | 'rateLimit';

export class PageWriteError extends Error {
	constructor(readonly reason: PageWriteErrorReason, readonly info?: object) {
		super(reason);
	}
}

const idSchema = { type: 'string', format: 'misskey:id' };
const blocks = { type: 'array', items: { type: 'object', additionalProperties: true } };
// The upstream Page entity does not export its endpoint schema through the workspace entry.
const fields = {
	title: { type: 'string' },
	name: { type: 'string', pattern: /^[^\s:\/?#\[\]@!$&'()*+,;=\\%\x00-\x20]{1,256}$/.source, minLength: 1 },
	summary: { type: 'string', nullable: true },
	content: blocks,
	variables: blocks,
	script: { type: 'string' },
	eyeCatchingImageId: { ...idSchema, nullable: true },
	font: { type: 'string', enum: ['serif', 'sans-serif'] },
	alignCenter: { type: 'boolean' },
	hideTitleWhenPinned: { type: 'boolean' },
};

const createInput = compileInput<Omit<PageFields, 'summary' | 'eyeCatchingImageId'> & Partial<Pick<PageFields, 'summary' | 'eyeCatchingImageId'>>>({
	type: 'object',
	properties: {
		...fields,
		font: { ...fields.font, default: 'sans-serif' },
		alignCenter: { ...fields.alignCenter, default: false },
		hideTitleWhenPinned: { ...fields.hideTitleWhenPinned, default: false },
	},
	required: ['title', 'name', 'content', 'variables', 'script'],
});
const updateInput = compileInput<Partial<PageFields> & { pageId: string }>({
	type: 'object', properties: { pageId: idSchema, ...fields }, required: ['pageId'],
});
const deleteInput = compileInput<{ pageId: string }>({
	type: 'object', properties: { pageId: idSchema }, required: ['pageId'],
});

function referencedNotes(content: readonly unknown[]): Set<string> {
	const notes = new Set<string>();

	function collect(blocks: readonly unknown[]) {
		for (const block of blocks) {
			if (typeof block !== 'object' || block === null || !('type' in block)) {
				continue;
			}
			if (block.type === 'note' && 'note' in block && typeof block.note === 'string') {
				notes.add(block.note);
			}
			if (block.type === 'section' && 'children' in block && Array.isArray(block.children)) {
				collect(block.children);
			}
		}
	}

	collect(content);
	return notes;
}

export function createPageWriter(ports: PageWritePorts) {
	async function actor(access: AccessRequest, operation: WriteOperation, now: number) {
		const { userId } = requireCredential(access.credential);
		const facts = await ports.readActor(userId);
		if (operation !== 'delete') {
			await ports.limit(operation, userId, now);
		}
		if (facts.isSuspended) {
			throw new AccessDenied('YOUR_ACCOUNT_SUSPENDED');
		}
		if (operation !== 'delete' && facts.movedToUri) {
			throw new PageWriteError('moved');
		}
		access.authorizeFacts({ ...facts, isModerator: false, isAdministrator: false });
		return userId;
	}

	async function checkFile(userId: string, id: string | null | undefined) {
		if (id != null && !await ports.ownsFile(userId, id)) {
			throw new PageWriteError('file');
		}
	}

	return {
		async create(access: AccessRequest, input: unknown, now: number) {
			const userId = await actor(access, 'create', now);
			const { title, name, summary, content, variables, script, eyeCatchingImageId, font, alignCenter, hideTitleWhenPinned } = createInput(input);
			await checkFile(userId, eyeCatchingImageId);
			if (await ports.nameExists(userId, name)) {
				throw new PageWriteError('duplicate');
			}

			// Upstream checks again in PageService. A concurrent create can commit after the endpoint's
			// check, yielding NAME_ALREADY_EXISTS here before the insert can hit the unique constraint.
			if (await ports.nameExists(userId, name)) {
				throw new PageWriteError('duplicate');
			}

			// Creation commits the Page before touching Note counters, even if the counter write fails.
			const page = await ports.insert({
				id: ports.newId(ports.now()), userId, updatedAt: new Date(ports.now()), title, name, summary: summary ?? null,
				content, variables, script, eyeCatchingImageId: eyeCatchingImageId ?? null, font, alignCenter, hideTitleWhenPinned,
			});
			await ports.changeNoteCounts([...referencedNotes(page.content)], 1);
			return ports.pack(page, null, now);
		},

		async update(access: AccessRequest, input: unknown, now: number) {
			const userId = await actor(access, 'update', now);
			const { pageId, title, name, summary, content, variables, script, eyeCatchingImageId, font, alignCenter, hideTitleWhenPinned } = updateInput(input);
			await checkFile(userId, eyeCatchingImageId);

			await ports.transactions.run(async transaction => {
				const page = await transaction.lockForUpdate(pageId);
				if (!page) {
					throw new PageWriteError('missing');
				}
				if (page.userId !== userId) {
					throw new PageWriteError('denied');
				}
				if (name !== undefined && await transaction.nameExists(userId, name, pageId)) {
					throw new PageWriteError('duplicate');
				}

				await transaction.update(pageId, {
					updatedAt: new Date(ports.now()), title, name, summary: summary === undefined ? page.summary : summary,
					content, variables, script, eyeCatchingImageId, font, alignCenter, hideTitleWhenPinned,
				});
				if (content !== undefined) {
					const before = referencedNotes(page.content);
					const after = referencedNotes(content);
					await transaction.changeNoteCounts([...before].filter(id => !after.has(id)), -1);
					await transaction.changeNoteCounts([...after].filter(id => !before.has(id)), 1);
				}
			});
		},

		async delete(access: AccessRequest, input: unknown, now: number) {
			const userId = await actor(access, 'delete', now);
			const { pageId } = deleteInput(input);

			await ports.transactions.run(async transaction => {
				const locked = await transaction.lockForDelete(pageId);
				if (!locked) {
					throw new PageWriteError('missing');
				}
				const { page, auditPage } = locked;
				if (!await transaction.isModerator(userId, ports.now()) && page.userId !== userId) {
					throw new PageWriteError('denied');
				}
				await transaction.delete(page.id);

				if (page.userId !== userId) {
					const username = await transaction.ownerUsername(page.userId);
					await transaction.appendAudit({
						actorId: userId, type: 'deletePage', occurredAtMs: ports.now(),
						info: { pageId: page.id, pageUserId: page.userId, pageUserUsername: username, page: auditPage },
					});
				}
				await transaction.changeNoteCounts([...referencedNotes(page.content)], -1);
			});
		},
	};
}
