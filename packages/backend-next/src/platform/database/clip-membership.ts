/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { QueryFailedError } from 'typeorm';
import { MiClip, MiClipFavorite, MiClipNote, MiNote } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';
import type { ClipMembershipPorts } from '../../modules/clip/membership.js';

export function createClipMembershipStore(manager: EntityManager) {
	const memberships = manager.getRepository(MiClipNote);
	const favorites = manager.getRepository(MiClipFavorite);
	const notes = manager.getRepository(MiNote);
	return {
		countNotes: id => memberships.countBy({ clipId: id }),
		async insertMembership(row) {
			try {
				await memberships.insert(row);
			} catch (error) {
				if (error instanceof QueryFailedError) {
					if (error.driverError.code === '23505') {
						return 'duplicate';
					}
					if (typeof error.driverError.detail === 'string' && error.driverError.detail.includes('is not present in table "note".')) {
						return 'missing-note';
					}
				}
				throw error;
			}
		},
		async removeMembership(clipId, noteId) {
			return (await memberships.delete({ clipId, noteId })).affected !== 0;
		},
		findFavorite: (clipId, userId) => favorites.findOneBy({ clipId, userId }),
		async insertFavorite(row) {
			await favorites.insert(row);
		},
		async removeFavorite(id) {
			await favorites.delete(id);
		},
		async touch(id: string, now: number) {
			await manager.getRepository(MiClip).update(id, { lastClippedAt: new Date(now) });
		},
		async adjustCount(noteId: string, delta: 1 | -1) {
			if (delta === 1) {
				await notes.increment({ id: noteId }, 'clippedCount', 1);
			} else {
				await notes.decrement({ id: noteId }, 'clippedCount', 1);
			}
		},
	} satisfies Pick<ClipMembershipPorts, 'countNotes' | 'insertMembership' | 'removeMembership' | 'findFavorite' | 'insertFavorite' | 'removeFavorite'> & {
		touch(id: string, now: number): Promise<void>;
		adjustCount(noteId: string, delta: 1 | -1): Promise<void>;
	};
}
