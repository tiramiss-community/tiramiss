/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiSwSubscription, MiUser } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';
import type { PushRegistrationPorts, PushSubscription } from '../../modules/push-registration/public.js';

export function createPushRegistrationStore(manager: EntityManager): Pick<PushRegistrationPorts, 'readActor' | 'find' | 'findAll' | 'insert' | 'update' | 'remove'> {
	const subscriptions = manager.getRepository(MiSwSubscription);
	const row = (value: MiSwSubscription): PushSubscription => ({ id: value.id, userId: value.userId, endpoint: value.endpoint, auth: value.auth, publickey: value.publickey, sendReadMessage: value.sendReadMessage });
	return {
		async readActor(userId) {
			const actor = await manager.getRepository(MiUser).findOneByOrFail({ id: userId });
			return { isSuspended: actor.isSuspended, isModerator: false, isAdministrator: false };
		},
		async find(where) {
			const value = await subscriptions.findOneBy(where); return value ? row(value) : null;
		},
		async findAll(where) {
			return (await subscriptions.findBy(where)).map(row);
		},
		async insert(value) {
			await subscriptions.insert(value);
		},
		async update(id, sendReadMessage) {
			await subscriptions.update(id, { sendReadMessage });
		},
		async remove(ids) {
			await subscriptions.delete(ids);
		},
	};
}
