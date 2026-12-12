/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { In, IsNull } from 'typeorm';
import { MiDriveFile, MiEmoji } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';
import type { EmojiMutationStore } from '../../modules/emoji/admin-mutations.js';

export function createEmojiMutationStore(manager: EntityManager): EmojiMutationStore {
	const emojis = manager.getRepository(MiEmoji);
	const drive = manager.getRepository(MiDriveFile);
	return {
		findDriveFile: id => drive.findOne({ where: { id }, select: { url: true, webpublicUrl: true, type: true, webpublicType: true } }),
		findLocal: name => emojis.findOneBy({ name, host: IsNull() }),
		hasLocalName: name => emojis.existsBy({ name, host: IsNull() }),
		find: id => emojis.findOneBy({ id }),
		require: id => emojis.findOneByOrFail({ id }),
		findMany: ids => emojis.findBy({ id: In(ids) }),
		async insert(row) {
			await emojis.insert(row);
			return row;
		},
		async update(id, patch) {
			await emojis.update(id, patch);
		},
		async updateMany(ids, patch) {
			await emojis.update({ id: In(ids) }, patch);
		},
		async remove(id) {
			await emojis.delete(id);
		},
	};
}
