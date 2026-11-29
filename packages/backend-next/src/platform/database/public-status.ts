/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MoreThan } from 'typeorm';
import { MiUser } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';

export function countOnlineUsers(manager: EntityManager, after: Date) {
	return manager.getRepository(MiUser).countBy({ lastActiveDate: MoreThan(after) });
}
