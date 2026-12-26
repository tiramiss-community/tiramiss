/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { AccessDenied, compileInput, requireCredential } from '../access/public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
import type { ModerationLogEntry } from '../audit/public.js';
export interface GalleryFields {
	title: string;
	description?: string | null;
	fileIds: string[];
	isSensitive: boolean;
}
export interface GalleryRow extends GalleryFields {
	id: string;
	userId: string;
	updatedAt: Date;
	likedCount: number;
	tags: string[];
}
export interface GalleryPorts {
	readActor(id: string, now: number): Promise<AccessFacts & {
		movedToUri: string | null;
		rateLimitFactor: number;
	}>;
	limit(operation: 'create' | 'update', id: string, factor: number): Promise<void>;
	find(id: string): Promise<GalleryRow | null>;
	ownedFiles(ids: string[], userId: string): Promise<string[]>;
	insert(row: Omit<GalleryRow, 'likedCount' | 'tags'>): Promise<GalleryRow>;
	update(id: string, userId: string, change: Partial<GalleryFields> & {
		updatedAt: Date;
	}): Promise<void>;
	delete(id: string): Promise<void>;
	load(row: GalleryRow, viewerId: string | null, now: number): Promise<{
		user: Record<string, unknown>;
		files: Record<string, unknown>[];
		isLiked?: boolean;
	}>;
	ownerUsername(id: string): Promise<string>;
	audit(entry: ModerationLogEntry): void;
	newId(): string;
	now(): number;
	createdAtFromId(id: string): number;
}
export class GalleryError extends Error {
	constructor(readonly code: string, readonly id: string, message: string, readonly info?: object) {
		super(message);
	}
}
const postId = { type: 'string', format: 'misskey:id' };
const fields = { title: { type: 'string', minLength: 1 }, description: { type: 'string', nullable: true }, fileIds: { type: 'array', uniqueItems: true, minItems: 1, maxItems: 32, items: postId }, isSensitive: { type: 'boolean', default: false } };
const createInput = compileInput<GalleryFields>({ type: 'object', properties: fields, required: ['title', 'fileIds'] });
const updateInput = compileInput<Partial<GalleryFields> & {
	postId: string;
}>({ type: 'object', properties: { postId, ...fields }, required: ['postId'] });
const idInput = compileInput<{
	postId: string;
}>({ type: 'object', properties: { postId }, required: ['postId'] });
const missing = { show: '1137bf14-c5b0-4604-85bb-5b5371b1cd45', delete: 'ae52f367-4bd7-4ecd-afc6-5672fff427f5' };
export function renderGallery(row: GalleryRow, materials: Awaited<ReturnType<GalleryPorts['load']>>, createdAtFromId: GalleryPorts['createdAtFromId']) {
	return { id: row.id, createdAt: new Date(createdAtFromId(row.id)).toISOString(), updatedAt: row.updatedAt.toISOString(), userId: row.userId, user: materials.user, title: row.title, description: row.description, fileIds: row.fileIds, files: materials.files, ...(row.tags.length ? { tags: row.tags } : {}), isSensitive: row.isSensitive, likedCount: row.likedCount, ...('isLiked' in materials ? { isLiked: materials.isLiked } : {}) };
}
export function createGallery(ports: GalleryPorts) {
	async function actor(access: AccessRequest, operation: 'create' | 'update' | 'delete', now: number) {
		const credential = requireCredential(access.credential);
		const facts = await ports.readActor(credential.userId, now);
		if (operation !== 'delete') {
			await ports.limit(operation, credential.userId, facts.rateLimitFactor);
		}
		if (facts.isSuspended) {
			throw new AccessDenied('YOUR_ACCOUNT_SUSPENDED');
		}
		if (operation !== 'delete' && facts.movedToUri) {
			throw new GalleryError('YOUR_ACCOUNT_MOVED', '56f20ec9-fd06-4fa5-841b-edd6d7d4fa31', 'You have moved your account.');
		}
		access.authorizeFacts(facts);
		return { userId: credential.userId, facts };
	}

	async function find(id: string, operation: keyof typeof missing) {
		const row = await ports.find(id);
		if (!row) {
			throw new GalleryError('NO_SUCH_POST', missing[operation], 'No such post.');
		}
		return row;
	}

	const pack = async (row: GalleryRow, viewerId: string | null, now: number) => renderGallery(row, await ports.load(row, viewerId, now), ports.createdAtFromId);

	async function ownedFiles(ids: string[], userId: string) {
		const files = await ports.ownedFiles(ids, userId);
		if (!files.length) {
			throw new Error();
		}
		return files;
	}

	return {
		async create(access: AccessRequest, input: unknown, now: number) {
			const { userId } = await actor(access, 'create', now);
			const ps = createInput(input);
			const fileIds = await ownedFiles(ps.fileIds, userId);
			const row = await ports.insert({ id: ports.newId(), userId, updatedAt: new Date(ports.now()), title: ps.title, description: ps.description, fileIds, isSensitive: ps.isSensitive });
			return pack(row, userId, now);
		},
		async show(access: AccessRequest, input: unknown, now: number) {
			const ps = idInput(input);
			return pack(await find(ps.postId, 'show'), access.credential?.userId ?? null, now);
		},
		async update(access: AccessRequest, input: unknown, now: number) {
			const { userId } = await actor(access, 'update', now);
			const ps = updateInput(input);
			const fileIds = ps.fileIds ? await ownedFiles(ps.fileIds, userId) : undefined;
			const change = { updatedAt: new Date(ports.now()), title: ps.title, description: ps.description, fileIds, isSensitive: ps.isSensitive };
			await ports.update(ps.postId, userId, { ...Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined)), updatedAt: change.updatedAt });
			const row = await ports.find(ps.postId);
			if (!row) {
				throw new Error();
			}
			return pack(row, userId, now);
		},
		async delete(access: AccessRequest, input: unknown, now: number) {
			const { userId, facts } = await actor(access, 'delete', now);
			const ps = idInput(input);
			const row = await find(ps.postId, 'delete');
			if (!facts.isModerator && row.userId !== userId) {
				throw new GalleryError('ACCESS_DENIED', 'c86e09de-1c48-43ac-a435-1c7e42ed4496', 'Access denied.');
			}
			await ports.delete(row.id);
			if (row.userId !== userId) {
				const username = await ports.ownerUsername(row.userId);
				ports.audit({ actorId: userId, type: 'deleteGalleryPost', info: { postId: row.id, postUserId: row.userId, postUserUsername: username, post: row }, occurredAtMs: ports.now() });
			}
		},
	};
}
