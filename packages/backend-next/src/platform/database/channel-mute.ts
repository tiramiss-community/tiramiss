/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiChannel, MiChannelMuting, MiUser } from 'backend-upstream/entities';
import { In, LessThan } from 'typeorm';
import type { EntityManager } from 'typeorm';
export function createChannelMuteStore(manager: EntityManager) {
	const rows = manager.getRepository(MiChannelMuting);
	return {
		async readActor(id: string) {
			const user = await manager.getRepository(MiUser).findOneByOrFail({ id });
			return { isSuspended: user.isSuspended, movedToUri: user.movedToUri, isModerator: false, isAdministrator: false };
		},
		channelExists: (id: string) => manager.getRepository(MiChannel).existsBy({ id }),
		async insert(row: {
			id: string;
			userId: string;
			channelId: string;
			expiresAt: Date | null;
		}) {
			await rows.insert(row);
		},
		async delete(userId: string, channelId: string) {
			await rows.delete({ userId, channelId });
		},
		async read(userId: string): Promise<Set<string>> {
			return new Set((await rows.find({ where: { userId }, select: { channelId: true } })).map(row => row.channelId));
		},
		async eraseExpired(now: number): Promise<string[]> {
			const expired = await rows.find({ where: { expiresAt: LessThan(new Date(now)) }, select: { id: true, userId: true } });
			await rows.delete({ id: In(expired.map(row => row.id)) });
			return [...new Set(expired.map(row => row.userId))];
		},
	};
}
