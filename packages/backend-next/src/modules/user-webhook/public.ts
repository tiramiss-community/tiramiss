/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { compileInput, requireCredential } from '../access/public.js';
import type { TransactionRunner } from '../../application/transaction.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';

export const webhookEvents = ['mention', 'unfollow', 'follow', 'followed', 'note', 'reply', 'renote', 'reaction'] as const;

export const NOTE_WEBHOOK_EVENTS = ['note', 'reply', 'renote', 'mention'] as const;
export const FOLLOW_WEBHOOK_EVENTS = ['follow', 'unfollow', 'followed'] as const;

export type NoteWebhookEvent = typeof NOTE_WEBHOOK_EVENTS[number];
export type UserWebhookEvent =
	| { type: NoteWebhookEvent; content: { note: Record<string, unknown> } }
	| { type: typeof FOLLOW_WEBHOOK_EVENTS[number]; content: { user: Record<string, unknown> } };

export interface UserWebhookTarget { id: string; userId: string; url: string; secret: string }

interface Settings {
	name: string;
	url: string;
	secret: string;
	on: (typeof webhookEvents)[number][];
	active: boolean;
}

export interface UserWebhook extends Settings {
	id: string;
	userId: string;
	latestSentAt: Date | null;
	latestStatus: number | null;
}

type CreatedWebhook = Pick<UserWebhook, 'id' | 'userId' | 'name' | 'url' | 'secret' | 'on'>;
type ChangedEvent = 'webhookCreated' | 'webhookUpdated' | 'webhookDeleted';

export interface UserWebhookCreation {
	lockOwner(userId: string): Promise<void>;
	count(userId: string): Promise<number>;
	readLimit(userId: string): Promise<number>;
	insert(row: CreatedWebhook): Promise<UserWebhook>;
}

export interface UserWebhookStore {
	readActor(id: string): Promise<AccessFacts>;
	create: TransactionRunner<UserWebhookCreation>;
	list(userId: string): Promise<UserWebhook[]>;
	find(id: string, userId: string): Promise<UserWebhook | null>;
	update(id: string, userId: string, changes: Partial<Settings>): Promise<UserWebhook | null>;
	delete(id: string, userId: string): Promise<UserWebhook | null>;
}

export type UserWebhookOperation = 'create' | 'delete' | 'list' | 'show' | 'update';

const noSuchWebhook = {
	show: '50f614d9-3047-4f7e-90d8-ad6b2d5fb098',
	update: 'fb0fea69-da18-45b1-828d-bd4fd1612518',
	delete: 'bae73e5a-5522-4965-ae19-3a8688e71d82',
};

export class UserWebhookError extends Error {
	constructor(readonly code: string, readonly id: string, message: string) {
		super(message);
	}
}

const settingsProperties = {
	name: { type: 'string', minLength: 1, maxLength: 100 },
	url: { type: 'string', minLength: 1, maxLength: 1024 },
	secret: { type: 'string', maxLength: 1024 },
	on: { type: 'array', items: { type: 'string', enum: webhookEvents } },
};

const webhookId = { type: 'string', format: 'misskey:id' };
const createInput = compileInput<Omit<Settings, 'active'>>({
	type: 'object',
	properties: { ...settingsProperties, secret: { ...settingsProperties.secret, default: '' } },
	required: ['name', 'url', 'on'],
});
const updateInput = compileInput<Partial<Omit<Settings, 'secret'>> & { webhookId: string; secret?: string | null }>({
	type: 'object',
	properties: { webhookId, ...settingsProperties, secret: { ...settingsProperties.secret, nullable: true }, active: { type: 'boolean' } },
	required: ['webhookId'],
});
const referenceInput = compileInput<{ webhookId: string }>({
	type: 'object', properties: { webhookId }, required: ['webhookId'],
});
const listInput = compileInput<object>({ type: 'object', properties: {} });

function packWebhook(row: UserWebhook) {
	const { id, userId, name, on, url, secret, active, latestSentAt, latestStatus } = row;
	return { id, userId, name, on, url, secret, active, latestSentAt: latestSentAt?.toISOString() ?? null, latestStatus };
}

export function createUserWebhookManagement(ports: UserWebhookStore & {
	newId(): string;
	publish(type: ChangedEvent, row: UserWebhook): void;
}) {
	return {
		async execute(operation: UserWebhookOperation, access: AccessRequest, raw: unknown) {
			const { userId } = requireCredential(access.credential);
			access.authorizeFacts(await ports.readActor(userId));

			switch (operation) {
				case 'list':
					listInput(raw);
					return (await ports.list(userId)).map(packWebhook);
				case 'create': {
					const { name, url, secret, on } = createInput(raw);
					const row = await ports.create.run(async store => {
						await store.lockOwner(userId);
						if (await store.count(userId) >= await store.readLimit(userId)) {
							throw new UserWebhookError('TOO_MANY_WEBHOOKS', '87a9bb19-111e-4e37-81d3-a3e7426453b0', 'You cannot create webhook any more.');
						}
						return store.insert({ id: ports.newId(), userId, name, url, secret, on });
					});
					ports.publish('webhookCreated', row);
					return packWebhook(row);
				}
				case 'show': {
					const row = await ports.find(referenceInput(raw).webhookId, userId);
					if (row !== null) {
						return packWebhook(row);
					}
					break;
				}
				case 'update': {
					const { webhookId, name, url, secret, on, active } = updateInput(raw);
					const row = await ports.update(webhookId, userId, { name, url, secret: secret === null ? '' : secret, on, active });
					if (row !== null) {
						ports.publish('webhookUpdated', row);
						return;
					}
					break;
				}
				case 'delete': {
					const row = await ports.delete(referenceInput(raw).webhookId, userId);
					if (row !== null) {
						ports.publish('webhookDeleted', row);
						return;
					}
					break;
				}
			}

			throw new UserWebhookError('NO_SUCH_WEBHOOK', noSuchWebhook[operation], 'No such webhook.');
		},
	};
}
