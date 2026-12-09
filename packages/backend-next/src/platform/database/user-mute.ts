/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiUser, MiMuting, MiRenoteMuting } from 'backend-upstream/entities';
import { In, LessThan } from 'typeorm';
import type { EntityManager } from 'typeorm';
import type { MuteKind, UserMuteRow } from '../../modules/user-mute/public.js';
export function createUserMuteStore(manager: EntityManager) {
	function repository(kind: MuteKind) {
		return manager.getRepository<MiMuting | MiRenoteMuting>(kind === 'mute' ? MiMuting : MiRenoteMuting);
	}

	return {
		async readActor(id: string) {
			const user = await manager.getRepository(MiUser).findOneByOrFail({ id });
			return { isSuspended: user.isSuspended, movedToUri: user.movedToUri, isModerator: false, isAdministrator: false };
		},
		userExists: (id: string) => manager.getRepository(MiUser).existsBy({ id }),
		find: (kind: MuteKind, muterId: string, muteeId: string) =>
			repository(kind).findOne({ where: { muterId, muteeId }, select: { id: true, muterId: true, muteeId: true } }),
		async insert(kind: MuteKind, row: UserMuteRow & { expiresAt: Date | null }) {
			const { expiresAt, ...base } = row;
			await repository(kind).insert(kind === 'mute' ? { ...base, expiresAt } : base);
		},
		async remove(kind: MuteKind, rows: readonly UserMuteRow[]) {
			if (rows.length > 0) {
				await repository(kind).delete({ id: In(rows.map((row) => row.id)) });
			}
		},
		async read(kind: MuteKind, muterId: string) {
			return new Set((await repository(kind).find({ where: { muterId }, select: { muteeId: true } })).map((row) => row.muteeId));
		},
		async expired(now: number): Promise<UserMuteRow[]> {
			return manager
				.getRepository(MiMuting)
				.find({ where: { expiresAt: LessThan(new Date(now)) }, select: { id: true, muterId: true, muteeId: true } });
		},
	};
}
