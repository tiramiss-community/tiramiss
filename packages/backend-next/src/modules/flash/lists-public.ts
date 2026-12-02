/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { AccessDenied, compileInput, requireCredential } from '../access/public.js';
import { FlashError, renderFlash } from './public.js';
import type { AccessRequest } from '../access/public.js';
import type { PaginationInput } from '../shared/pagination.js';
import type { FlashPorts, FlashRow } from './public.js';
export type FlashListOperation = 'featured' | 'my' | 'my-likes' | 'search' | 'users';
export interface FlashListInput extends PaginationInput { limit: number; offset?: number; userId?: string; query?: string; search?: string | null }
export interface FlashListPorts extends Pick<FlashPorts, 'readActor' | 'find' | 'load' | 'newId' | 'createdAtFromId'> {
	list(operation: FlashListOperation, input: FlashListInput, actorId: string | null): Promise<{ row: FlashRow; likeId?: string }[]>;
	findLike(flashId: string, userId: string): Promise<{ id: string } | null>;
	insertLike(id: string, flashId: string, userId: string): Promise<void>;
	deleteLike(id: string): Promise<void>;
	startCountChange(id: string, amount: 1 | -1): void;
	loadMany(rows: FlashRow[], viewerId: string | null, now: number): Promise<Map<string, Awaited<ReturnType<FlashPorts['load']>>>>;
}
const id = { type: 'string', format: 'misskey:id' };
const cursors = { sinceId: id, untilId: id, sinceDate: { type: 'integer' }, untilDate: { type: 'integer' } };
const limit = { type: 'integer', minimum: 1, maximum: 100, default: 10 };
const search = { type: 'string', minLength: 1, maxLength: 100 };
const listInputs = {
	featured: compileInput<FlashListInput>({ type: 'object', properties: { offset: { type: 'integer', minimum: 0, default: 0 }, limit }, required: [] }),
	my: compileInput<FlashListInput>({ type: 'object', properties: { ...cursors, limit }, required: [] }),
	'my-likes': compileInput<FlashListInput>({ type: 'object', properties: { ...cursors, limit, search: { ...search, nullable: true } }, required: [] }),
	search: compileInput<FlashListInput>({ type: 'object', properties: { ...cursors, limit: { ...limit, default: 5 }, query: search }, required: ['query'] }),
	users: compileInput<FlashListInput>({ type: 'object', properties: { ...cursors, limit, userId: id }, required: ['userId'] }),
};
const likeInput = compileInput<{ flashId: string }>({ type: 'object', properties: { flashId: id }, required: ['flashId'] });
export function createFlashLists(ports: FlashListPorts) {
	async function actor(access: AccessRequest, now: number, moved: boolean) {
		const credential = requireCredential(access.credential);
		const facts = await ports.readActor(credential.userId, now);
		if (facts.isSuspended) {
			throw new AccessDenied('YOUR_ACCOUNT_SUSPENDED');
		}
		if (moved && facts.movedToUri) {
			throw new FlashError('YOUR_ACCOUNT_MOVED', '56f20ec9-fd06-4fa5-841b-edd6d7d4fa31', 'You have moved your account.');
		}
		access.authorize(facts);
		return credential.userId;
	}

	return {
		async list(operation: FlashListOperation, access: AccessRequest, input: unknown, now: number) {
			const actorId = operation === 'my' || operation === 'my-likes' ? await actor(access, now, false) : access.credential?.userId ?? null;
			const ps = listInputs[operation](input);
			const rows = await ports.list(operation, ps, actorId);
			const viewer = operation === 'my' || operation === 'users' ? null : actorId;
			const materials = operation === 'my-likes' ? null : await ports.loadMany(rows.map(({ row }) => row), viewer, now);
			return Promise.all(rows.map(async ({ row, likeId }) => {
				const flash = renderFlash(row, materials ? materials.get(row.id)! : await ports.load(row, viewer, now), ports.createdAtFromId);
				return operation === 'my-likes' ? { id: likeId!, flash } : flash;
			}));
		},
		async mutate(operation: 'like' | 'unlike', access: AccessRequest, input: unknown, now: number) {
			const userId = await actor(access, now, true);
			const ps = likeInput(input);
			const flash = await ports.find(ps.flashId);
			if (!flash) {
				throw new FlashError('NO_SUCH_FLASH', operation === 'like' ? 'c07c1491-9161-4c5c-9d75-01906f911f73' : 'afe8424a-a69e-432d-a5f2-2f0740c62410', 'No such flash.');
			}
			if (operation === 'like' && flash.userId === userId) {
				throw new FlashError('YOUR_FLASH', '3fd8a0e7-5955-4ba9-85bb-bf3e0c30e13b', 'You cannot like your flash.');
			}
			const existing = await ports.findLike(flash.id, userId);
			if (operation === 'like') {
				if (existing) {
					throw new FlashError('ALREADY_LIKED', '010065cf-ad43-40df-8067-abff9f4686e3', 'The flash has already been liked.');
				}
				await ports.insertLike(ports.newId(), flash.id, userId);
				ports.startCountChange(flash.id, 1);
			} else {
				if (!existing) {
					throw new FlashError('NOT_LIKED', '755f25a7-9871-4f65-9f34-51eaad9ae0ac', 'You have not liked that flash.');
				}
				await ports.deleteLike(existing.id);
				ports.startCountChange(flash.id, -1);
			}
		},
	};
}
