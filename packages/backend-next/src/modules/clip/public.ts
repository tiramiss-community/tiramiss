/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { AccessDenied, compileInput, requireCredential } from '../access/public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';

export interface ClipRow {
	id: string;
	userId: string;
	name: string;
	description: string | null;
	isPublic: boolean;
	lastClippedAt: Date | null;
}
export interface ClipMaterial {
	user: Record<string, unknown>;
	favoritedCount: number;
	isFavorited?: boolean;
	notesCount?: number;
}
export type ClipOperation = 'create' | 'update' | 'delete' | 'show';
export interface ClipPorts {
	readActor(id: string): Promise<AccessFacts & { movedToUri: string | null }>;
	readLimit(id: string): Promise<number>;
	count(userId: string): Promise<number>;
	find(id: string, userId?: string): Promise<ClipRow | null>;
	insert(row: ClipRow): Promise<ClipRow>;
	update(id: string, change: { name?: string; isPublic?: boolean; description: string | null }): Promise<void>;
	delete(id: string): Promise<void>;
	load(row: ClipRow, viewerId: string | null): Promise<ClipMaterial>;
	updated(id: string): void;
	deleted(id: string): void;
	newId(now: number): string;
	now(): number;
	createdAtFromId(id: string): number;
}
export class ClipError extends Error {
	constructor(readonly code: string, readonly id: string, message: string) {
		super(message);
	}
}
const properties = { name: { type: 'string', minLength: 1, maxLength: 100 }, isPublic: { type: 'boolean' }, description: { type: 'string', nullable: true, maxLength: 2048 } };
const clipId = { type: 'string', format: 'misskey:id' };
const createInput = compileInput<{ name: string; isPublic: boolean; description?: string | null }>({ type: 'object', properties: { ...properties, isPublic: { type: 'boolean', default: false } }, required: ['name'] });
const updateInput = compileInput<{ clipId: string; name?: string; isPublic?: boolean; description?: string | null }>({ type: 'object', properties: { ...properties, clipId }, required: ['clipId'] });
const referenceInput = compileInput<{ clipId: string }>({ type: 'object', properties: { clipId }, required: ['clipId'] });
const missingIds = { show: 'c3c5fe33-d62c-44d2-9ea5-d997703f5c20', update: 'b4d92d70-b216-46fa-9a3f-a8c811699257', delete: '70ca08ba-6865-4630-b6fb-8494759aa754' };

export function renderClip(row: ClipRow, material: ClipMaterial, createdAtFromId: ClipPorts['createdAtFromId']) {
	return { id: row.id, createdAt: new Date(createdAtFromId(row.id)).toISOString(), lastClippedAt: row.lastClippedAt?.toISOString() ?? null, userId: row.userId, user: material.user, name: row.name, description: row.description, isPublic: row.isPublic, favoritedCount: material.favoritedCount, ...(material.isFavorited === undefined ? {} : { isFavorited: material.isFavorited }), ...(material.notesCount === undefined ? {} : { notesCount: material.notesCount }) };
}
export function createClipManagement(ports: ClipPorts) {
	async function pack(row: ClipRow, viewerId: string | null) {
		const material = await ports.load(row, viewerId);
		return renderClip(row, material, ports.createdAtFromId);
	}

	return {
		async execute(operation: ClipOperation, access: AccessRequest, raw: unknown) {
			const viewerId = access.credential?.userId ?? null;
			if (operation !== 'show') {
				const actor = requireCredential(access.credential);
				const facts = await ports.readActor(actor.userId);
				if (facts.isSuspended) {
					throw new AccessDenied('YOUR_ACCOUNT_SUSPENDED');
				}
				if ((operation === 'create' || operation === 'update') && facts.movedToUri) {
					throw new ClipError('YOUR_ACCOUNT_MOVED', '56f20ec9-fd06-4fa5-841b-edd6d7d4fa31', 'You have moved your account.');
				}
				access.authorizeFacts(facts);
			}
			if (operation === 'create') {
				const ps = createInput(raw);
				if (await ports.count(viewerId!) >= await ports.readLimit(viewerId!)) {
					throw new ClipError('TOO_MANY_CLIPS', '920f7c2d-6208-4b76-8082-e632020f5883', 'You cannot create clip any more.');
				}
				const row = await ports.insert({ id: ports.newId(ports.now()), userId: viewerId!, name: ps.name, isPublic: ps.isPublic, description: ps.description || null, lastClippedAt: null });
				return pack(row, viewerId);
			}
			const ps = operation === 'update' ? updateInput(raw) : referenceInput(raw);
			const row = await ports.find(ps.clipId, operation === 'show' ? undefined : viewerId!);
			if (row === null || (operation === 'show' && !row.isPublic && row.userId !== viewerId)) {
				throw new ClipError('NO_SUCH_CLIP', missingIds[operation], 'No such clip.');
			}
			if (operation === 'show') {
				return pack(row, viewerId);
			}
			if (operation === 'delete') {
				// Source notifies before deletion, even if the database subsequently rejects it.
				ports.deleted(row.id);
				await ports.delete(row.id);
				return;
			}
			const change = ps as ReturnType<typeof updateInput>;
			await ports.update(row.id, { name: change.name, isPublic: change.isPublic, description: change.description || null });
			ports.updated(row.id);
			const updated = await ports.find(row.id);
			if (updated === null) {
				throw Error('Clip disappeared after update');
			}
			return pack(updated, viewerId);
		},
	};
}
