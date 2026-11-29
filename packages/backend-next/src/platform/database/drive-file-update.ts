/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { In } from 'typeorm';
import { AuthenticationFailed } from '../../modules/access/public.js';
import { MiDriveFile, MiDriveFolder, MiUser } from 'backend-upstream/entities';
import { evaluatePolicies, selectApplicableRoles, roleAccessFacts } from '../../modules/role/public.js';
import { renderDriveFile } from '../../modules/drive/files-public.js';
import { createDriveFileStore } from './drive-files.js';
import { readRoleAuthorizationFacts } from './role-authorization-facts.js';
import { readMeta } from './meta.js';
import type { EntityManager } from 'typeorm';
import type { DriveFileMutationPorts } from '../../modules/drive/file-update.js';
import type { DriveFileMediaOptions } from '../../modules/drive/files-public.js';
export function createDriveFileMutationStore(manager: EntityManager, media: DriveFileMediaOptions): Omit<DriveFileMutationPorts, 'publish' | 'audit' | 'now'> {
	const files = manager.getRepository(MiDriveFile);
	const reader = createDriveFileStore(manager, media);
	return {
		async readActor(id) {
			const user = await manager.getRepository(MiUser).findOneBy({ id });
			if (!user) {
				throw new AuthenticationFailed();
			}
			return { isSuspended: user.isSuspended, isModerator: false, isAdministrator: false };
		},
		async isModerator(id, now) {
			return roleAccessFacts(id, await readRoleAuthorizationFacts(manager, id, media.createdAtFromId), now).isModerator;
		},
		async readFile(id) {
			const file = await files.findOneBy({ id });
			return file ? { id: file.id, userId: file.userId, isSensitive: file.isSensitive } : null;
		},
		async readAlwaysMarkNsfw(userId, now) {
			if (userId === null) {
				return evaluatePolicies({ userId, roles: [], basePolicies: (await readMeta(manager)).policies, uploadLimitBytes: 0 }).alwaysMarkNsfw;
			}
			const facts = await readRoleAuthorizationFacts(manager, userId, media.createdAtFromId);
			return evaluatePolicies({ userId, roles: selectApplicableRoles(facts.roles, facts.assignments, facts.user, now), basePolicies: facts.instance.basePolicies, uploadLimitBytes: 0 }).alwaysMarkNsfw;
		},
		// Source postgres.ts ignores the null owner predicate for unowned files.
		folderExists: (id, userId) => manager.getRepository(MiDriveFolder).existsBy({ id, ...(userId === null ? {} : { userId }) }),
		async requireFolder(id, userId) {
			await manager.getRepository(MiDriveFolder).findOneByOrFail({ id, userId });
		},
		async update(id, values) {
			await files.update(id, values);
		},
		async move(ids, folderId, userId) {
			await files.update({ id: In(ids), userId }, { folderId });
		},
		async pack(id, now) {
			const [file] = await reader.find({ id });
			if (!file) {
				throw Error('file missing');
			}
			const materials = await reader.preload([file], { self: true }, now);
			return renderDriveFile(file, materials.proxyRemoteFiles, media, { self: true }, materials);
		},
		async readOwner(id) {
			const owner = await manager.getRepository(MiUser).findOneByOrFail({ id });
			return { username: owner.username, host: owner.host };
		},
	};
}
