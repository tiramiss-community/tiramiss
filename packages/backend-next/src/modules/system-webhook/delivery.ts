/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { compileInput, requireCredential } from '../access/public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';

export const systemWebhookEventTypes = [
	'abuseReport', 'abuseReportResolved', 'userCreated',
	'inactiveModeratorsWarning', 'inactiveModeratorsInvitationOnlyChanged',
] as const;
export type SystemWebhookEventType = typeof systemWebhookEventTypes[number];

interface AbuseReportPayload {
	id: string;
	targetUserId: string;
	targetUser: Record<string, unknown> | null;
	targetUserHost: string | null;
	reporterId: string;
	reporter: Record<string, unknown> | null;
	reporterHost: string | null;
	assigneeId: string | null;
	assignee: Record<string, unknown> | null;
	resolved: boolean;
	forwarded: boolean;
	comment: string;
	moderationNote: string;
	resolvedAs: 'accept' | 'reject' | null;
}

export type SystemWebhookEvent =
	| { type: 'abuseReport' | 'abuseReportResolved'; content: AbuseReportPayload }
	| { type: 'userCreated'; content: Record<string, unknown> }
	| { type: 'inactiveModeratorsWarning'; content: { remainingTime: { time: number; asDays: number; asHours: number } } }
	| { type: 'inactiveModeratorsInvitationOnlyChanged'; content: Record<string, never> };

export interface SystemWebhookTarget { id: string; url: string; secret: string }

export function createSystemWebhookDelivery(ports: {
	readActive(): Promise<readonly (SystemWebhookTarget & { isActive: boolean; on: readonly SystemWebhookEventType[] })[]>;
	enqueue(target: SystemWebhookTarget, event: SystemWebhookEvent): Promise<void>;
}) {
	return async (event: SystemWebhookEvent, options?: { excludes?: readonly string[] }): Promise<void> => {
		const hooks = await ports.readActive();
		await Promise.all(hooks
			.filter(hook => hook.isActive && hook.on.includes(event.type) && !options?.excludes?.includes(hook.id))
			.map(hook => ports.enqueue(hook, event)));
	};
}

export class NoSuchSystemWebhookForTest extends Error {}

const testInput = compileInput<{
	webhookId: string;
	type: SystemWebhookEventType;
	override?: { url?: string; secret?: string };
}>({
	type: 'object',
	properties: {
		webhookId: { type: 'string', format: 'misskey:id' },
		type: { type: 'string', enum: systemWebhookEventTypes },
		override: { type: 'object', properties: { url: { type: 'string' }, secret: { type: 'string' } } },
	},
	required: ['webhookId', 'type'],
});

function dummyUser(index: number) {
	return {
		id: `dummy-user-${index}`, name: `DummyUser${index}`, username: `dummy${index}`,
		host: null, avatarUrl: '', avatarBlurhash: null, avatarDecorations: [],
		isBot: false, isCat: true, emojis: {}, onlineStatus: 'active', badgeRoles: [],
	};
}

function testEvent(type: SystemWebhookEventType): SystemWebhookEvent {
	switch (type) {
		case 'abuseReport':
		case 'abuseReportResolved': {
			const targetUser = dummyUser(1);
			const reporter = dummyUser(2);
			const assignee = type === 'abuseReportResolved' ? dummyUser(3) : null;
			return { type, content: {
				id: 'dummy-abuse-report1', targetUserId: targetUser.id, targetUser, reporterId: reporter.id, reporter,
				assigneeId: assignee?.id ?? null, assignee, resolved: assignee !== null, forwarded: false,
				comment: 'This is a dummy report for testing purposes.', targetUserHost: null, reporterHost: null,
				resolvedAs: null, moderationNote: 'foo',
			} };
		}
		case 'userCreated':
			return { type, content: dummyUser(1) };
		case 'inactiveModeratorsWarning':
			return { type, content: { remainingTime: { time: 100000, asDays: 1, asHours: 24 } } };
		case 'inactiveModeratorsInvitationOnlyChanged':
			return { type, content: {} };
	}
}

export function createSystemWebhookTest(ports: {
	readActor(userId: string, atMs: number): Promise<AccessFacts>;
	find(id: string): Promise<SystemWebhookTarget | null>;
	startDelivery(target: SystemWebhookTarget, event: SystemWebhookEvent): void;
}) {
	return async (access: AccessRequest, input: unknown, atMs: number): Promise<void> => {
		const { userId } = requireCredential(access.credential);
		access.authorizeFacts(await ports.readActor(userId, atMs));
		const { webhookId, type, override } = testInput(input);
		const target = await ports.find(webhookId);
		if (target === null) {
			throw new NoSuchSystemWebhookForTest();
		}
		ports.startDelivery({ id: target.id, url: override?.url ?? target.url, secret: override?.secret ?? target.secret }, testEvent(type));
	};
}
