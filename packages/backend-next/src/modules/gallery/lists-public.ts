/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { AccessDenied, compileInput, requireCredential } from '../access/public.js';
import { GalleryError, renderGallery } from './public.js';
import type { AccessRequest } from '../access/public.js';
import type { PaginationInput } from '../shared/pagination.js';
import type { GalleryPorts, GalleryRow } from './public.js';
export type GalleryListOperation = 'featured' | 'popular' | 'posts' | 'my' | 'likes' | 'users';
export interface GalleryListInput extends PaginationInput { limit: number; userId?: string; postIds?: string[] }
export interface GalleryListPorts extends Pick<GalleryPorts, 'readActor' | 'find' | 'newId' | 'createdAtFromId' | 'now'> {
	list(operation: GalleryListOperation, input: GalleryListInput, actorId: string | null): Promise<{ row: GalleryRow; likeId?: string }[]>;
	findLike(postId: string, userId: string): Promise<{ id: string } | null>;
	insertLike(id: string, postId: string, userId: string): Promise<void>;
	deleteLike(id: string): Promise<void>;
	startCountChange(id: string, amount: 1 | -1): void;
	loadMany(rows: GalleryRow[], viewerId: string | null, now: number): Promise<Map<string, Awaited<ReturnType<GalleryPorts['load']>>>>;
	getRanking(): Promise<string[]>;
	updateRanking(id: string, amount: 1 | -1): Promise<void>;
}
const id = { type: 'string', format: 'misskey:id' };
const cursors = { sinceId: id, untilId: id, sinceDate: { type: 'integer' }, untilDate: { type: 'integer' } };
const limit = { type: 'integer', minimum: 1, maximum: 100, default: 10 };
const listInputs = {
	featured: compileInput<GalleryListInput>({ type: 'object', properties: { limit, untilId: id }, required: [] }),
	popular: compileInput<GalleryListInput>({ type: 'object', properties: {}, required: [] }),
	posts: compileInput<GalleryListInput>({ type: 'object', properties: { ...cursors, limit }, required: [] }),
	my: compileInput<GalleryListInput>({ type: 'object', properties: { ...cursors, limit }, required: [] }),
	likes: compileInput<GalleryListInput>({ type: 'object', properties: { ...cursors, limit }, required: [] }),
	users: compileInput<GalleryListInput>({ type: 'object', properties: { ...cursors, limit, userId: id }, required: ['userId'] }),
};
export const galleryRankingWindow = 259200000;
const likeInput = compileInput<{ postId: string }>({ type: 'object', properties: { postId: id }, required: ['postId'] });
export function createGalleryLists(ports: GalleryListPorts) {
	async function actor(access: AccessRequest, now: number, moved: boolean) {
		const credential = requireCredential(access.credential);
		const facts = await ports.readActor(credential.userId, now);
		if (facts.isSuspended) {
			throw new AccessDenied('YOUR_ACCOUNT_SUSPENDED');
		}
		if (moved && facts.movedToUri) {
			throw new GalleryError('YOUR_ACCOUNT_MOVED', '56f20ec9-fd06-4fa5-841b-edd6d7d4fa31', 'You have moved your account.');
		}
		access.authorizeFacts(facts);
		return credential.userId;
	}

	return {
		async list(operation: GalleryListOperation, access: AccessRequest, input: unknown, now: number) {
			const actorId = operation === 'my' || operation === 'likes' ? await actor(access, now, false) : access.credential?.userId ?? null;
			const ps = listInputs[operation](input);
			if (operation === 'featured') {
				ps.postIds = (await ports.getRanking()).sort((a, b) => a > b ? -1 : 1).filter(id => !ps.untilId || id < ps.untilId).slice(0, ps.limit);
				if (ps.postIds.length === 0) {
					return [];
				}
			}
			const rows = await ports.list(operation, ps, actorId);
			const materials = await ports.loadMany(rows.map(({ row }) => row), actorId, now);
			return rows.map(({ row, likeId }) => {
				const post = renderGallery(row, materials.get(row.id)!, ports.createdAtFromId);
				return operation === 'likes' ? { id: likeId!, post } : post;
			});
		},
		async mutate(operation: 'like' | 'unlike', access: AccessRequest, input: unknown, now: number) {
			const userId = await actor(access, now, true);
			const ps = likeInput(input);
			const gallery = await ports.find(ps.postId);
			if (!gallery) {
				throw new GalleryError('NO_SUCH_POST', operation === 'like' ? '56c06af3-1287-442f-9701-c93f7c4a62ff' : 'c32e6dd0-b555-4413-925e-b3757d19ed84', 'No such post.');
			}
			if (operation === 'like' && gallery.userId === userId) {
				throw new GalleryError('YOUR_POST', 'f78f1511-5ebc-4478-a888-1198d752da68', 'You cannot like your post.');
			}
			const existing = await ports.findLike(gallery.id, userId);
			if (operation === 'like') {
				if (existing) {
					throw new GalleryError('ALREADY_LIKED', '40e9ed56-a59c-473a-bf3f-f289c54fb5a7', 'The post has already been liked.');
				}
				await ports.insertLike(ports.newId(), gallery.id, userId);
				if (ports.now() - ports.createdAtFromId(gallery.id) < galleryRankingWindow) {
					await ports.updateRanking(gallery.id, 1);
				}
				ports.startCountChange(gallery.id, 1);
			} else {
				if (!existing) {
					throw new GalleryError('NOT_LIKED', 'e3e8e06e-be37-41f7-a5b4-87a8250288f0', 'You have not liked that post.');
				}
				await ports.deleteLike(existing.id);
				if (ports.now() - ports.createdAtFromId(gallery.id) < galleryRankingWindow) {
					await ports.updateRanking(gallery.id, -1);
				}
				ports.startCountChange(gallery.id, -1);
			}
		},
	};
}
