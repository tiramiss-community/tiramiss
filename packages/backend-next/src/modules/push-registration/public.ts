/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { compileInput, requireCredential } from '../access/public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';

export interface PushSubscription {
	id: string;
	userId: string;
	endpoint: string;
	auth: string;
	publickey: string;
	sendReadMessage: boolean;
}
export interface PushRegistrationPorts {
	readActor(userId: string): Promise<AccessFacts>;
	find(where: Partial<PushSubscription>): Promise<PushSubscription | null>;
	findAll(where: Partial<PushSubscription>): Promise<PushSubscription[]>;
	insert(row: PushSubscription): Promise<void>;
	update(id: string, sendReadMessage: boolean): Promise<void>;
	remove(ids: string[]): Promise<void>;
	newId(): string;
	publicKey(): Promise<string | null>;
	refresh(userId: string): void;
	limit(userId: string): Promise<void>;
}
export class PushRegistrationError extends Error {
	constructor(readonly code: string, readonly id: string, message: string, readonly info?: object) {
		super(message);
	}
}
const tuple = { endpoint: { type: 'string' }, auth: { type: 'string' }, publickey: { type: 'string' } };
const registerInput = compileInput<{ endpoint: string; auth: string; publickey: string; sendReadMessage: boolean }>({ type: 'object', properties: { ...tuple, sendReadMessage: { type: 'boolean', default: false } }, required: ['endpoint', 'auth', 'publickey'] });
const showInput = compileInput<{ endpoint: string }>({ type: 'object', properties: { endpoint: tuple.endpoint }, required: ['endpoint'] });
const updateInput = compileInput<{ endpoint: string; sendReadMessage?: boolean }>({ type: 'object', properties: { endpoint: tuple.endpoint, sendReadMessage: { type: 'boolean' } }, required: ['endpoint'] });
const unregisterInput = compileInput<{ endpoint: string; auth: string; publickey: string }>({ type: 'object', properties: tuple, required: ['endpoint', 'auth', 'publickey'] });
export function isValidPushEndpoint(endpoint: string): boolean {
	try {
		const url = new URL(endpoint);
		return url.protocol === 'https:' && url.username === '' && url.password === '';
	} catch {
		return false;
	}
}
const view = (row: PushSubscription) => ({ userId: row.userId, endpoint: row.endpoint, sendReadMessage: row.sendReadMessage });
export function createPushRegistration(ports: PushRegistrationPorts) {
	async function actor(access: AccessRequest) {
		const credential = requireCredential(access.credential);
		access.authorizeFacts(await ports.readActor(credential.userId));
		return credential.userId;
	}

	return {
		async register(access: AccessRequest, raw: unknown) {
			const userId = await actor(access);
			const input = registerInput(raw);
			if (!isValidPushEndpoint(input.endpoint)) {
				throw new PushRegistrationError('INVALID_ENDPOINT', '4432adbe-17c0-4f9f-b43c-9ceb2f8910fe', 'Invalid push endpoint.');
			}
			const existing = await ports.find({ userId, endpoint: input.endpoint, auth: input.auth, publickey: input.publickey });
			if (existing) {
				return { state: 'already-subscribed', key: await ports.publicKey(), ...view(existing) };
			}
			const row = { id: ports.newId(), userId, endpoint: input.endpoint, auth: input.auth, publickey: input.publickey, sendReadMessage: input.sendReadMessage };
			await ports.insert(row);
			ports.refresh(userId);
			return { state: 'subscribed', key: await ports.publicKey(), ...view(row) };
		},
		async 'show-registration'(access: AccessRequest, raw: unknown) {
			const userId = await actor(access);
			const input = showInput(raw);
			const row = await ports.find({ userId, endpoint: input.endpoint });
			return row ? view(row) : null;
		},
		async 'update-registration'(access: AccessRequest, raw: unknown) {
			const userId = await actor(access);
			const input = updateInput(raw);
			const row = await ports.find({ userId, endpoint: input.endpoint });
			if (!row) {
				throw new PushRegistrationError('NO_SUCH_REGISTRATION', ' b09d8066-8064-5613-efb6-0e963b21d012', 'No such registration.');
			}
			if (input.sendReadMessage !== undefined) {
				row.sendReadMessage = input.sendReadMessage;
			}
			await ports.update(row.id, row.sendReadMessage);
			ports.refresh(userId);
			return view(row);
		},
		async unregister(access: AccessRequest, raw: unknown) {
			if (access.credential) {
				await ports.limit(access.credential.userId);
			}
			const input = unregisterInput(raw);
			const rows = await ports.findAll({ ...(access.credential ? { userId: access.credential.userId } : {}), endpoint: input.endpoint, auth: input.auth, publickey: input.publickey });
			if (!rows.length) {
				return;
			}
			await ports.remove(rows.map(row => row.id));
			for (const userId of new Set(rows.map(row => row.userId))) {
				ports.refresh(userId);
			}
		},
	};
}
