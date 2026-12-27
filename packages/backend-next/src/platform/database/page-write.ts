/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { In, Not } from 'typeorm';
import { MiDriveFile, MiNote, MiPage, MiUser } from 'backend-upstream/entities';
import { AuthenticationFailed } from '../../modules/access/public.js';
import { evaluatePolicies, roleAccessFacts, selectApplicableRoles } from '../../modules/role/public.js';
import { appendModerationLog } from './moderation-log.js';
import { migratePageContent, toPageRow } from './pages.js';
import { readFromPrimary } from './primary-read.js';
import { readRoleAuthorizationFacts } from './role-authorization-facts.js';
import { createTransactionRunner } from './transaction-runner.js';
import type { DataSource, EntityManager, QueryBuilder } from 'typeorm';
import type { PageChanges, PageInsert, PageRow, PageWriteTransaction } from '../../modules/page/public.js';

async function changeNoteCounts(manager: EntityManager, ids: readonly string[], delta: 1 | -1): Promise<void> {
	if (ids.length > 0) {
		await manager.getRepository(MiNote).increment({ id: In(ids) }, 'pageCount', delta);
	}
}

function toMigratedPageRow(page: MiPage): PageRow {
	return { ...toPageRow(page), content: migratePageContent(page.content).content };
}

function pageValues(query: QueryBuilder<MiPage>, fields: PageInsert | PageChanges) {
	const { content, variables, ...columns } = fields;
	// TypeORM's deep partial type cannot represent arbitrary JSONB block values.
	if (content !== undefined) {
		query.setParameter('content', JSON.stringify(migratePageContent(content).content));
	}
	if (variables !== undefined) {
		query.setParameter('variables', JSON.stringify(variables));
	}
	return {
		...columns,
		content: content === undefined ? undefined : () => 'CAST(:content AS jsonb)',
		variables: variables === undefined ? undefined : () => 'CAST(:variables AS jsonb)',
	};
}

export function createPageWriteStore(source: DataSource, ids: { createdAtFromId(id: string): number; newId(now: number): string }) {
	const { manager } = source;
	const pages = manager.getRepository(MiPage);
	return {
		async readActor(id: string) {
			const user = await manager.getRepository(MiUser).findOne({ where: { id }, select: { isSuspended: true, movedToUri: true } });
			if (user === null) {
				throw new AuthenticationFailed();
			}
			return user;
		},
		async readRateLimitFactor(id: string, now: number) {
			const facts = await readRoleAuthorizationFacts(manager, id, ids.createdAtFromId);
			const roles = selectApplicableRoles(facts.roles, facts.assignments, facts.user, now);
			return evaluatePolicies({ userId: id, roles, basePolicies: facts.instance.basePolicies, uploadLimitBytes: 0 }).rateLimitFactor;
		},
		ownsFile: (userId: string, id: string) => manager.getRepository(MiDriveFile).existsBy({ id, userId }),
		nameExists: (userId: string, name: string) => pages.existsBy({ userId, name }),
		async insert(page: PageInsert) {
			const query = pages.createQueryBuilder().insert();
			await query.values({ ...pageValues(query, page), visibility: 'public' }).execute();
			// The inserted row must be visible before its Note counts can be updated.
			return readFromPrimary(source, async primary => toPageRow(await primary.getRepository(MiPage).findOneByOrFail({ id: page.id })));
		},
		changeNoteCounts: (ids: readonly string[], delta: 1 | -1) => changeNoteCounts(manager, ids, delta),
		transactions: createTransactionRunner<PageWriteTransaction>(source, (transaction, { assertActive }) => {
			const pages = transaction.getRepository(MiPage);
			const users = transaction.getRepository(MiUser);
			return {
				async lockForUpdate(id) {
					assertActive();
					const page = await pages.findOne({ where: { id }, lock: { mode: 'for_no_key_update' } });
					return page && toMigratedPageRow(page);
				},
				async lockForDelete(id) {
					assertActive();
					const page = await pages.findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
					return page && {
						page: toMigratedPageRow(page),
						auditPage: { ...toPageRow(page), visibility: page.visibility, visibleUserIds: [...page.visibleUserIds] },
					};
				},
				nameExists(userId, name, exceptId) {
					assertActive();
					return pages.existsBy({ userId, name, id: Not(exceptId) });
				},
				async update(id, changes) {
					assertActive();
					const query = pages.createQueryBuilder().update();
					await query.set(pageValues(query, changes)).where({ id }).execute();
				},
				async delete(id) {
					assertActive();
					await pages.delete(id);
				},
				async isModerator(userId, now) {
					assertActive();
					const facts = await readRoleAuthorizationFacts(transaction, userId, ids.createdAtFromId);
					return roleAccessFacts(userId, facts, now).isModerator;
				},
				async ownerUsername(id) {
					assertActive();
					return (await users.findOneByOrFail({ id })).username;
				},
				appendAudit(entry) {
					assertActive();
					// Keep the audit on the deletion transaction so a count failure cannot record a deletion that rolled back.
					return appendModerationLog(transaction, entry, ids.newId);
				},
				changeNoteCounts(ids, delta) {
					assertActive();
					return changeNoteCounts(transaction, ids, delta);
				},
			};
		}),
	};
}
