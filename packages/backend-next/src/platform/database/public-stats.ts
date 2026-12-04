/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiNoteReaction, MiInstance } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';
import type { PublicStatsPorts } from '../../modules/stats/public.js';

export function createPublicStatsCounts(manager: EntityManager): Pick<PublicStatsPorts, 'reactions' | 'instances'> {
	return {
		reactions: () => manager.getRepository(MiNoteReaction).count({ cache: 3600000 }),
		instances: () => manager.getRepository(MiInstance).count({ cache: 3600000 }),
	};
}
