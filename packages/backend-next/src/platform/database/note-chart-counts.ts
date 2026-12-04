/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { IsNull, Not } from 'typeorm';
import { MiNote } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';

export function createNoteChartCounts(manager: EntityManager) {
	return async () => {
		const notes = manager.getRepository(MiNote);
		const [local, remote] = await Promise.all([notes.countBy({ userHost: IsNull() }), notes.countBy({ userHost: Not(IsNull()) })]);
		return { local, remote };
	};
}
