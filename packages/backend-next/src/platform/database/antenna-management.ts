/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiAntenna, MiUserList } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';
import type { AntennaPorts } from '../../modules/antenna/public.js';

export function createAntennaManagementStore(manager: EntityManager): Pick<AntennaPorts, 'count' | 'find' | 'list' | 'listOwned' | 'insert' | 'update' | 'delete'> {
	const antennas = manager.getRepository(MiAntenna);
	return {
		count: userId => antennas.countBy({ userId }),
		find: (id, userId) => antennas.findOneBy({ id, ...(userId === undefined ? {} : { userId }) }),
		list: userId => antennas.findBy({ userId }),
		listOwned: (id, userId) => manager.getRepository(MiUserList).existsBy({ id, userId }),
		async insert(row) {
			await antennas.insert(row);
			return antennas.findOneByOrFail({ id: row.id });
		},
		async update(id, change) {
			await antennas.update(id, change);
		},
		async delete(id) {
			await antennas.delete(id);
		},
	};
}
