/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import type { StreamFacts, StreamNote } from './policy.js';
import type { ServerStatsReader } from '../server-stats/public.js';
import type { QueueStatsReader } from '../queue/public.js';

export function object(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface StreamSelectionReader {
	ownsList(id: string, userId: string): Promise<boolean>;
	listMemberships(id: string): Promise<ReadonlyMap<string, { withReplies: boolean | undefined }>>;
	roleAvailable(id: string): Promise<boolean>;
	ownsAntenna(id: string, userId: string): Promise<boolean>;
}

export interface StreamPorts {
	clip?(id: string): Promise<{ userId: string; isPublic: boolean } | null>;
	reversiGame?: { command(gameId: string, userId: string, type: string, body: unknown): void };
	selection?: StreamSelectionReader;
	/** Start once immediately, then repeat; cancellation prevents later starts. */
	repeat?(callback: () => Promise<void>, milliseconds: number): () => void;
	facts(): StreamFacts;
	timelinePolicies?(): Promise<{ ltlAvailable: boolean; gtlAvailable: boolean }>;
	hidingFollowing?(): Promise<ReadonlySet<string>>;
	now(): number;
	send(value: { type: string; body: unknown }): void;
	repack(id: string): Promise<Record<string, unknown> | null>;
	reaction(note: StreamNote): Promise<string | undefined>;
	tokenPermissions?: readonly string[];
	queueStats?: QueueStatsReader;
	serverStats?: ServerStatsReader;
}

export interface StreamPublication {
	channel: string;
	message: unknown;
	facts: StreamFacts;
	hidingFollowing?(): Promise<ReadonlySet<string>>;
}

export interface StreamChannel {
	publish?(publication: StreamPublication): Promise<void>;
	onMessage?(type: string, body: unknown): void;
	dispose?(): void;
}

export interface StreamChannelDefinition {
	requireCredential: boolean;
	kind: string | null;
	shouldShare: boolean;
	create(context: { params: Record<string, unknown>; send(type: string, body: unknown): void }): StreamChannel | null | Promise<StreamChannel | null>;
}
