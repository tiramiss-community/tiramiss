/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createRoleCrud } from '../modules/role/public.js';
import { createRoleCrudTransactions } from '../platform/database/role-crud.js';
import { createRoleShowReader } from '../platform/database/role-show.js';
import { readFromPrimary } from '../platform/database/primary-read.js';
import { readRoleAuthorizationFacts } from '../platform/database/role-authorization-facts.js';
import { roleSnapshot } from '../platform/database/role-update-audit.js';
import type { DataSource } from 'typeorm';
import type { RoleChanges } from '../modules/role/public.js';

export function createRoleCrudApplication(parts: {
	dataSource: DataSource;
	ids: { createdAtFromId(id: string): number; newId(atMs: number): string };
	changes: RoleChanges;
	publishInternalEvent(type: string, body: object): Promise<void>;
}) {
	return createRoleCrud({
		transactions: createRoleCrudTransactions(parts.dataSource, parts.ids),
		authorizationFacts: { read: id => readFromPrimary(parts.dataSource, manager => readRoleAuthorizationFacts(manager, id, parts.ids.createdAtFromId)) },
		roles: createRoleShowReader(parts.dataSource.manager, parts.ids.createdAtFromId),
		changes: parts.changes,
		publish: (type, role) => parts.publishInternalEvent(type, roleSnapshot(role)),
		clock: Date.now,
	});
}
