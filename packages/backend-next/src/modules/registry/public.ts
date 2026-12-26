/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { compileInput, requireCredential } from '../access/public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';

export const registryOperations = ['get', 'get-all', 'get-detail', 'keys', 'keys-with-type', 'remove', 'scopes-with-domain', 'set'] as const;
export type RegistryOperation = typeof registryOperations[number];
export interface RegistryIdentity {
	userId: string;
	domain: string | null;
	scope: string[];
	key?: string;
}
export interface RegistryRow extends RegistryIdentity {
	id: string;
	updatedAt: Date;
	key: string;
	value: unknown;
}
export interface RegistryUpdate {
	scope: string[];
	key: string;
	value: unknown;
}
export interface RegistryPorts {
	readActor(userId: string): Promise<AccessFacts>;
	find(identity: RegistryIdentity): Promise<RegistryRow[]>;
	all(userId: string): Promise<Pick<RegistryRow, 'scope' | 'domain'>[]>;
	keys(identity: RegistryIdentity): Promise<string[]>;
	save(row: RegistryRow, existing: boolean): Promise<void>;
	remove(identity: RegistryIdentity): Promise<void>;
	now(): Date;
	newId(): string;
	publish(userId: string, update: RegistryUpdate): void;
}
export class RegistryKeyMissing extends Error {
	readonly code = 'NO_SUCH_KEY';
	readonly id: string;
	constructor(detail: boolean) {
		super('No such key.');
		this.id = detail ? '97a1e8e7-c0f7-47d2-957a-92e61256e01a' : 'ac3ed68a-62f0-422b-a7bc-d5e09e8f6a6a';
	}
}
interface Input {
	key: string;
	value: unknown;
	scope: string[];
	domain?: string | null;
}

function validator(operation: RegistryOperation) {
	if (operation === 'scopes-with-domain') {
		return compileInput<Input>({ type: 'object', properties: {}, required: [] });
	}
	const hasKey = ['get', 'get-detail', 'remove', 'set'].includes(operation);
	const required = ['scope'];
	if (hasKey) {
		required.push('key');
	}
	if (operation === 'set') {
		required.push('value');
	}
	return compileInput<Input>({
		type: 'object',
		properties: {
			...(hasKey ? { key: { type: 'string', ...(operation === 'set' ? { minLength: 1 } : {}) } } : {}),
			...(operation === 'set' ? { value: {} } : {}),
			scope: { type: 'array', default: [], items: { type: 'string', pattern: '^[a-zA-Z0-9_]+$' } },
			domain: { type: 'string', nullable: true },
		},
		required,
	});
}

const validators = Object.fromEntries(registryOperations.map(operation => [operation, validator(operation)])) as Record<RegistryOperation, (input: unknown) => Input>;

export function createRegistry(ports: RegistryPorts) {
	return {
		async execute(operation: RegistryOperation, access: AccessRequest, raw: unknown): Promise<unknown> {
			const actor = requireCredential(access.credential);
			access.authorizeFacts(await ports.readActor(actor.userId));
			const params = validators[operation](raw);
			if (operation === 'scopes-with-domain') {
				const result: { domain: string | null; scopes: string[][] }[] = [];
				for (const item of await ports.all(actor.userId)) {
					const target = result.find(entry => entry.domain === item.domain);
					if (target) {
						if (!target.scopes.some(scope => scope.join('.') === item.scope.join('.'))) {
							target.scopes.push(item.scope);
						}
					} else {
						result.push({ domain: item.domain, scopes: [item.scope] });
					}
				}
				return result;
			}
			let domain = params.domain ?? null;
			if (!actor.native) {
				if (actor.tokenId === undefined) {
					throw Error('Registry requires access token identity');
				}
				domain = actor.tokenId;
			}
			// Source set/remove treat an empty domain as NULL for lookup, but preserve it on insert.
			const identity = {
				userId: actor.userId,
				domain: (operation === 'set' || operation === 'remove') && domain === '' ? null : domain,
				scope: params.scope,
				...(['get', 'get-detail', 'set', 'remove'].includes(operation) ? { key: params.key } : {}),
			};
			if (operation === 'remove') {
				await ports.remove(identity);
				return;
			}
			if (operation === 'keys') {
				return ports.keys(identity);
			}
			const items = await ports.find(identity);
			if (operation === 'set') {
				const existing = items.at(0);
				await ports.save({
					id: existing?.id ?? ports.newId(),
					userId: actor.userId,
					domain,
					scope: params.scope,
					key: params.key,
					value: params.value,
					updatedAt: ports.now(),
				}, existing !== undefined);
				if (domain === null) {
					ports.publish(actor.userId, { scope: params.scope, key: params.key, value: params.value });
				}
				return;
			}
			if (operation === 'get' || operation === 'get-detail') {
				const item = items.at(0);
				if (!item) {
					throw new RegistryKeyMissing(operation === 'get-detail');
				}
				return operation === 'get' ? item.value : { updatedAt: item.updatedAt.toISOString(), value: item.value };
			}
			const result: Record<string, unknown> = {};
			for (const item of items) {
				result[item.key] = operation === 'get-all' ? item.value : item.value === null ? 'null' : Array.isArray(item.value) ? 'array' : typeof item.value;
			}
			return result;
		},
	};
}
