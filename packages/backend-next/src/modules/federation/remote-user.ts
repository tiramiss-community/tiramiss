/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { punyHost, toPuny } from './host.js';
import type { StartUserHashtags } from './user-hashtags.js';
import type { TransactionRunner } from '../../application/transaction.js';
import type { RemoteActorCreateScope, RemoteActorPlan } from './remote-actor.js';

export interface Account {
	username: string;
	host: string | null;
}
export interface ResolvedUser extends Account {
	id: string;
	uri: string | null;
}
export interface RemoteUserFacts extends ResolvedUser {
	tags: readonly string[];
	lastFetchedAtMs: number | null;
	isDeleted: boolean;
	movedToUri?: string | null;
}
export function normalizeAccount(account: Account, selfHost: string): Account {
	const host = account.host === null ? null : toPuny(account.host);
	return { username: account.username.toLowerCase(), host: host === toPuny(selfHost) ? null : host };
}
export function classifyRemoteUser(facts: RemoteUserFacts | null, now: number): 'missing' | 'fresh' | 'stale' {
	if (!facts) {
		return 'missing';
	}
	return facts.host !== null && (facts.lastFetchedAtMs === null || now - facts.lastFetchedAtMs > 86400000) ? 'stale' : 'fresh';
}
export interface RemoteUserPorts {
	selfHost: string;
	clearActorImages(id: string): Promise<void>;
	reportActorImageFailure(id: string, error: unknown): void;
	startActorInstanceRegistration(host: string): void;
	updateUsersChart(user: ResolvedUser, additional: boolean): void;
	startUserHashtags: StartUserHashtags;
	localId(uri: string): string | null;
	readByAccount(account: Account): Promise<RemoteUserFacts | null>;
	readByUri(uri: string): Promise<RemoteUserFacts | null>;
	readLocal(id: string): Promise<RemoteUserFacts | null>;
	markAttempt(id: string, now: number): Promise<void>;
	repairUri(id: string, uri: string): Promise<void>;
	webfinger(account: Account): Promise<string>;
	acquireActor(uri: string, existing: RemoteUserFacts | null, currentTime: () => number, newId: (now: number) => string): Promise<RemoteActorPlan>;
	insertActor(scope: RemoteActorCreateScope, plan: RemoteActorPlan): Promise<ResolvedUser>;
	refreshActor(id: string, plan: RemoteActorPlan): Promise<'updated' | 'skip'>;
	actorTransactions: TransactionRunner<RemoteActorCreateScope>;
}

export function webfingerUrl(query: string, useHttp: boolean): string {
	if (/^https?:\/\//.test(query)) {
		const u = new URL(query);
		return `${u.protocol}//${u.hostname}/.well-known/webfinger?${new URLSearchParams({ resource: query })}`;
	}
	const match = query.match(/^([^@]+)@(.*)/);
	if (!match) {
		throw new Error(`Invalid query (${query})`);
	}
	return `http${useHttp ? '' : 's'}://${match[2]}/.well-known/webfinger?${new URLSearchParams({ resource: `acct:${query}` })}`;
}
export function selectWebfingerSelf(finger: {
	links: {
		rel?: string;
		href: string;
	}[];
}): string {
	const self = finger.links.find(link => link.rel != null && link.rel.toLowerCase() === 'self');
	if (!self) {
		throw new Error('self link not found');
	}
	return self.href;
}

/** Acquire and register a previously unresolved actor through the shared transaction. */
export async function createRemotePerson(ports: RemoteUserPorts, uri: string, clock: () => number, newId: (now: number) => string): Promise<ResolvedUser> {
	const plan = await ports.acquireActor(uri, null, clock, newId);
	let created: ResolvedUser;
	let hashtagUser = plan.hashtagUser;
	try {
		created = await ports.actorTransactions.run(scope => ports.insertActor(scope, plan));
	} catch (error) {
		if (error && typeof error === 'object' && 'code' in error && error.code === '23505') {
			const canonical = await ports.readByUri(plan.uri);
			if (canonical) {
				created = canonical;
				hashtagUser = canonical;
			} else {
				throw error;
			}
		} else {
			throw error;
		}
	}
	ports.startActorInstanceRegistration(punyHost(uri));
	ports.updateUsersChart(created, true);
	ports.startUserHashtags(hashtagUser, plan.user.tags);
	// A present image can suppress both updates under upstream media policy.
	if (plan.bothImagesAbsent) {
		try {
			await ports.clearActorImages(created.id);
		} catch (error) {
			ports.reportActorImageFailure(created.id, error);
		}
	}
	return created;
}
