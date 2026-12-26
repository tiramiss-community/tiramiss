/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { compileInput, requireCredential } from '../access/public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
import type { ModerationLogEntry } from '../audit/public.js';
import type { TransactionRunner } from '../../application/transaction.js';

export const systemWebhookEvents = {
	created: 'systemWebhookCreated',
	updated: 'systemWebhookUpdated',
	deleted: 'systemWebhookDeleted',
} as const;
export type SystemWebhookChange = typeof systemWebhookEvents[keyof typeof systemWebhookEvents];

export interface SystemWebhookSettings<Event extends string> {
	isActive: boolean;
	name: string;
	on: Event[];
	url: string;
	secret: string;
}

export interface SystemWebhook<Event extends string> extends SystemWebhookSettings<Event> {
	id: string;
	updatedAt: Date;
	latestSentAt: Date | null;
	latestStatus: number | null;
}

export interface SystemWebhookFilter<Event extends string> {
	isActive?: boolean;
	on?: Event[];
}

export interface SystemWebhookWrites<Event extends string> {
	insert(id: string, settings: SystemWebhookSettings<Event>): Promise<SystemWebhook<Event>>;
	lock(id: string): Promise<SystemWebhook<Event>>;
	update(id: string, settings: SystemWebhookSettings<Event>, updatedAt: Date): Promise<SystemWebhook<Event>>;
	delete(id: string): Promise<void>;
}

export class NoSuchSystemWebhook extends Error {}

function pack<Event extends string>(row: SystemWebhook<Event>) {
	return {
		id: row.id, isActive: row.isActive, updatedAt: row.updatedAt.toISOString(),
		latestSentAt: row.latestSentAt?.toISOString() ?? null, latestStatus: row.latestStatus,
		name: row.name, on: row.on, url: row.url, secret: row.secret,
	};
}

export function createSystemWebhookManagement<Event extends string>(ports: {
	eventTypes: readonly Event[];
	readActor(userId: string, atMs: number): Promise<AccessFacts>;
	find(id: string): Promise<SystemWebhook<Event> | null>;
	list(filter: SystemWebhookFilter<Event>): Promise<SystemWebhook<Event>[]>;
	writes: TransactionRunner<SystemWebhookWrites<Event>>;
	newId(atMs: number): string;
	clock(): number;
	publish(type: SystemWebhookChange, row: SystemWebhook<Event>): void;
	audit(entry: ModerationLogEntry): void;
}) {
	const id = { type: 'string', format: 'misskey:id' };
	const isActive = { type: 'boolean' };
	const on = { type: 'array', items: { type: 'string', enum: ports.eventTypes } };
	const attributes = {
		isActive, name: { type: 'string', minLength: 1, maxLength: 255 }, on,
		url: { type: 'string', minLength: 1, maxLength: 1024 },
		secret: { type: 'string', maxLength: 1024, default: '' },
	};
	const required = ['isActive', 'name', 'on', 'url'];
	const settingsInput = compileInput<SystemWebhookSettings<Event>>({ type: 'object', properties: attributes, required });
	const updateInput = compileInput<SystemWebhookSettings<Event> & { id: string }>({
		type: 'object', properties: { id, ...attributes }, required: ['id', ...required],
	});
	const idInput = compileInput<{ id: string }>({ type: 'object', properties: { id }, required: ['id'] });
	const listInput = compileInput<SystemWebhookFilter<Event>>({ type: 'object', properties: { isActive, on } });

	function settings({ isActive, name, on, url, secret }: SystemWebhookSettings<Event>): SystemWebhookSettings<Event> {
		return { isActive, name, on, url, secret };
	}

	async function authorize(access: AccessRequest, atMs: number): Promise<string> {
		const { userId } = requireCredential(access.credential);
		return access.authorizeFacts(await ports.readActor(userId, atMs)).userId;
	}

	return {
		async create(access: AccessRequest, input: unknown, atMs: number) {
			const actorId = await authorize(access, atMs);
			const values = settings(settingsInput(input));
			const row = await ports.writes.run(store => store.insert(ports.newId(ports.clock()), values));
			ports.publish(systemWebhookEvents.created, row);
			ports.audit({ actorId, type: 'createSystemWebhook', occurredAtMs: ports.clock(), info: { systemWebhookId: row.id, webhook: row } });
			return pack(row);
		},
		async update(access: AccessRequest, input: unknown, atMs: number) {
			const actorId = await authorize(access, atMs);
			const params = updateInput(input);
			const { before, after } = await ports.writes.run(async store => {
				const before = await store.lock(params.id);
				const updatedAtMs = ports.clock();
				const after = await store.update(before.id, settings(params), new Date(updatedAtMs));
				return { before, after };
			});
			ports.publish(systemWebhookEvents.updated, after);
			ports.audit({ actorId, type: 'updateSystemWebhook', occurredAtMs: ports.clock(), info: { systemWebhookId: after.id, before, after } });
			return pack(after);
		},
		async delete(access: AccessRequest, input: unknown, atMs: number) {
			const actorId = await authorize(access, atMs);
			const { id } = idInput(input);
			const row = await ports.writes.run(async store => {
				const row = await store.lock(id);
				await store.delete(id);
				return row;
			});
			ports.publish(systemWebhookEvents.deleted, row);
			ports.audit({ actorId, type: 'deleteSystemWebhook', occurredAtMs: ports.clock(), info: { systemWebhookId: row.id, webhook: row } });
		},
		async show(access: AccessRequest, input: unknown, atMs: number) {
			await authorize(access, atMs);
			const row = await ports.find(idInput(input).id);
			if (row === null) {
				throw new NoSuchSystemWebhook();
			}
			return pack(row);
		},
		async list(access: AccessRequest, input: unknown, atMs: number) {
			await authorize(access, atMs);
			const rows = await ports.list(listInput(input));
			return rows.sort((a, b) => a.id.localeCompare(b.id)).map(pack);
		},
	};
}

export { createSystemWebhookDelivery, createSystemWebhookTest, NoSuchSystemWebhookForTest, systemWebhookEventTypes } from './delivery.js';
export type { SystemWebhookEvent, SystemWebhookEventType, SystemWebhookTarget } from './delivery.js';
