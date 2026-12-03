/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { LessThan } from 'typeorm';
import { MiReversiGame } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';
export async function deleteOutdatedReversiGames(manager: EntityManager, beforeId: string): Promise<void> {
	await manager.getRepository(MiReversiGame).delete({ id: LessThan(beforeId), isStarted: false });
}
