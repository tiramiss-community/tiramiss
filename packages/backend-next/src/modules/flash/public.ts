/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { AccessDenied, compileInput, requireCredential } from '../access/public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
import type { ModerationLogEntry } from '../audit/public.js';
export interface FlashFields {
	title: string;
	summary: string;
	script: string;
	permissions: string[];
	visibility: 'public' | 'private';
}
export interface FlashRow extends FlashFields {
	id: string;
	userId: string;
	updatedAt: Date;
	likedCount: number;
}
export interface FlashPorts {
	readActor(id: string, now: number): Promise<AccessFacts & { movedToUri: string | null; rateLimitFactor: number }>;
	limit(operation: 'create' | 'update', id: string, factor: number): Promise<void>;
	find(id: string): Promise<FlashRow | null>;
	insert(row: Omit<FlashRow, 'likedCount'>): Promise<FlashRow>;
	update(id: string, change: Partial<FlashFields> & { updatedAt: Date }): Promise<void>;
	delete(id: string): Promise<void>;
	load(row: FlashRow, viewerId: string | null, now: number): Promise<{ user: Record<string, unknown>; isLiked?: boolean }>;
	ownerUsername(id: string): Promise<string>;
	audit(entry: ModerationLogEntry): void;
	newId(): string;
	now(): number;
	createdAtFromId(id: string): number;
}
export class FlashError extends Error {
	constructor(readonly code: string, readonly id: string, message: string, readonly info?: object) {
		super(message);
	}
}
const fields = { title: { type: 'string' }, summary: { type: 'string' }, script: { type: 'string' }, permissions: { type: 'array', items: { type: 'string' } }, visibility: { type: 'string', enum: ['public', 'private'] } };
const flashId = { type: 'string', format: 'misskey:id' };
const createInput = compileInput<FlashFields>({ type: 'object', properties: { ...fields, visibility: { ...fields.visibility, default: 'public' } }, required: ['title', 'summary', 'script', 'permissions'] });
const updateInput = compileInput<Partial<FlashFields> & { flashId: string }>({ type: 'object', properties: { flashId, ...fields }, required: ['flashId'] });
const idInput = compileInput<{ flashId: string }>({ type: 'object', properties: { flashId }, required: ['flashId'] });
const missing = { show: 'f0d34a1a-d29a-401d-90ba-1982122b5630', update: '611e13d2-309e-419a-a5e4-e0422da39b02', delete: 'de1623ef-bbb3-4289-a71e-14cfa83d9740' };
export function renderFlash(row: FlashRow, materials: { user: Record<string, unknown>; isLiked?: boolean }, createdAtFromId: FlashPorts['createdAtFromId']) {
	return { id: row.id, createdAt: new Date(createdAtFromId(row.id)).toISOString(), updatedAt: row.updatedAt.toISOString(), userId: row.userId, user: materials.user, title: row.title, summary: row.summary, script: row.script, visibility: row.visibility, likedCount: row.likedCount, ...('isLiked' in materials ? { isLiked: materials.isLiked } : {}) };
}
export function createFlash(ports: FlashPorts) {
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
			throw new FlashError('YOUR_ACCOUNT_MOVED', '56f20ec9-fd06-4fa5-841b-edd6d7d4fa31', 'You have moved your account.');
		}
		access.authorizeFacts(facts);
		return { userId: credential.userId, facts };
	}

	async function find(id: string, operation: keyof typeof missing) {
		const row = await ports.find(id);
		if (!row) {
			throw new FlashError('NO_SUCH_FLASH', missing[operation], 'No such flash.');
		}
		return row;
	}

	const pack = async (row: FlashRow, viewerId: string | null, now: number) => renderFlash(row, await ports.load(row, viewerId, now), ports.createdAtFromId);
	return {
		async create(access: AccessRequest, input: unknown, now: number) {
			const { userId } = await actor(access, 'create', now);
			const ps = createInput(input);
			const row = await ports.insert({ id: ports.newId(), userId, updatedAt: new Date(ports.now()), title: ps.title, summary: ps.summary, script: ps.script, permissions: ps.permissions, visibility: ps.visibility });
			// The source create endpoint deliberately packs without a viewer.
			return pack(row, null, now);
		},
		async show(access: AccessRequest, input: unknown, now: number) {
			const ps = idInput(input);
			return pack(await find(ps.flashId, 'show'), access.credential?.userId ?? null, now);
		},
		async update(access: AccessRequest, input: unknown, now: number) {
			const { userId } = await actor(access, 'update', now);
			const ps = updateInput(input);
			const row = await find(ps.flashId, 'update');
			if (row.userId !== userId) {
				throw new FlashError('ACCESS_DENIED', '08e60c88-5948-478e-a132-02ec701d67b2', 'Access denied.');
			}
			const change = Object.fromEntries(Object.entries(ps).filter(([key]) => Object.hasOwn(fields, key)));
			await ports.update(row.id, { ...change, updatedAt: new Date(ports.now()) });
		},
		async delete(access: AccessRequest, input: unknown, now: number) {
			const { userId, facts } = await actor(access, 'delete', now);
			const ps = idInput(input);
			const row = await find(ps.flashId, 'delete');
			if (!facts.isModerator && row.userId !== userId) {
				throw new FlashError('ACCESS_DENIED', '1036ad7b-9f92-4fff-89c3-0e50dc941704', 'Access denied.');
			}
			await ports.delete(row.id);
			if (row.userId !== userId) {
				const username = await ports.ownerUsername(row.userId);
				ports.audit({ actorId: userId, type: 'deleteFlash', info: { flashId: row.id, flashUserId: row.userId, flashUserUsername: username, flash: row }, occurredAtMs: ports.now() });
			}
		},
	};
}
