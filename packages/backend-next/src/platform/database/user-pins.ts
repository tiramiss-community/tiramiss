/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiNote, MiUser, MiUserNotePining } from 'backend-upstream/entities';
import { readRoleAuthorizationFacts } from './role-authorization-facts.js';
import { evaluatePolicies, selectApplicableRoles } from '../../modules/role/public.js';
import { createTransactionRunner } from './transaction-runner.js';
import type { DataSource, EntityManager } from 'typeorm';
import type { UserPinScope } from '../../modules/user-pins/public.js';

export function createUserPinStore(manager: EntityManager) {
	const pins = manager.getRepository(MiUserNotePining);
	return {
		readActor: (id: string) => manager.getRepository(MiUser).findOneOrFail({
			where: { id }, select: { id: true, host: true, isSuspended: true, movedToUri: true },
		}),
		readOwnNote: (userId: string, id: string) => manager.getRepository(MiNote).findOne({
			where: { id, userId }, select: { visibility: true, localOnly: true },
		}),
		async readPinIds(userId: string) {
			return (await pins.find({ where: { userId }, order: { id: 'DESC' }, select: { noteId: true } })).map(pin => pin.noteId);
		},
		async removePin(userId: string, noteId: string) {
			await pins.delete({ userId, noteId });
		},
	};
}

export function createUserPinTransactions(source: DataSource, createdAtFromId: (id: string) => number, currentTime: () => number) {
	return createTransactionRunner<UserPinScope>(source, (manager, { assertActive }) => {
		const store = createUserPinStore(manager);
		return {
			async lockUser(id) {
				assertActive();
				// Read and insert under the same lock so competing adds share the current pin count.
				await manager.getRepository(MiUser).findOneOrFail({
					where: { id }, lock: { mode: 'for_no_key_update' }, select: { id: true },
				});
			},
			readOwnNote(userId, noteId) {
				assertActive();
				return store.readOwnNote(userId, noteId);
			},
			readPinIds(userId) {
				assertActive();
				return store.readPinIds(userId);
			},
			async readPinLimit(userId) {
				assertActive();
				const facts = await readRoleAuthorizationFacts(manager, userId, createdAtFromId);
				const roles = selectApplicableRoles(facts.roles, facts.assignments, facts.user, currentTime());
				return evaluatePolicies({ userId, roles, basePolicies: facts.instance.basePolicies, uploadLimitBytes: 0 }).pinLimit;
			},
			async insertPin(id, userId, noteId) {
				assertActive();
				await manager.getRepository(MiUserNotePining).insert({ id, userId, noteId });
			},
		};
	}, 'READ COMMITTED');
}
