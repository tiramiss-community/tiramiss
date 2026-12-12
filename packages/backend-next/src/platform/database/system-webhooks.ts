/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MiSystemWebhook } from 'backend-upstream/entities';
import { createTransactionRunner } from './transaction-runner.js';
import { readFromPrimary } from './primary-read.js';
import type { DataSource } from 'typeorm';
import type { SystemWebhookFilter, SystemWebhookWrites } from '../../modules/system-webhook/public.js';

type SystemWebhookEventType = MiSystemWebhook['on'][number];
const systemWebhookEventTypes = Object.keys({
	abuseReport: true,
	abuseReportResolved: true,
	userCreated: true,
	inactiveModeratorsWarning: true,
	inactiveModeratorsInvitationOnlyChanged: true,
} satisfies Record<SystemWebhookEventType, true>) as SystemWebhookEventType[];

export function createSystemWebhookStore(source: DataSource) {
	return {
		eventTypes: systemWebhookEventTypes,
		find: (id: string) => source.getRepository(MiSystemWebhook).findOneBy({ id }),
		list(filter: SystemWebhookFilter<SystemWebhookEventType>) {
			const query = source.getRepository(MiSystemWebhook).createQueryBuilder('webhook');
			if (filter.isActive !== undefined) {
				query.andWhere('webhook.isActive = :isActive', { isActive: filter.isActive });
			}
			if (filter.on?.length) {
				query.andWhere(':on <@ webhook.on', { on: filter.on });
			}
			return query.getMany();
		},
		readActive: () => readFromPrimary(source, manager => manager.getRepository(MiSystemWebhook).findBy({ isActive: true })),
		writes: createTransactionRunner<SystemWebhookWrites<SystemWebhookEventType>>(source, (manager, { assertActive }) => {
			const rows = manager.getRepository(MiSystemWebhook);
			return {
				async insert(id, settings) {
					assertActive();
					await rows.insert({ ...settings, id });
					return rows.findOneByOrFail({ id });
				},
				lock(id) {
					assertActive();
					return rows.findOneOrFail({ where: { id }, lock: { mode: 'pessimistic_write' } });
				},
				async update(id, settings, updatedAt) {
					assertActive();
					await rows.update({ id }, { ...settings, updatedAt });
					return rows.findOneByOrFail({ id });
				},
				async delete(id) {
					assertActive();
					await rows.delete({ id });
				},
			};
		}),
	};
}
