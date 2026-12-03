/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import corpus from '../../../../docs/superpowers/compatibility/registry/corpus.json' with { type: 'json' };
import source from '../../../../docs/superpowers/compatibility/registry/observations.json' with { type: 'json' };
import { createRegistryEndpoints } from '../../src/http/registry-api.js';
import { createRegistry } from '../../src/modules/registry/public.js';
import { createAccessRequest, InputInvalid } from '../../src/modules/access/public.js';
import type { RegistryOperation, RegistryRow } from '../../src/modules/registry/public.js';

test('set publishes only after a successful native-domain write', async () => {
	const events: unknown[] = [];
	let fail = true;
	const application = createRegistry({
		readActor: async () => ({ isSuspended: false, isModerator: false, isAdministrator: false }),
		find: async () => [], all: async () => [], keys: async () => [], remove: async () => {},
		save: async () => {
			if (fail) {
				throw Error('save unavailable');
			}
		},
		newId: () => 'id', now: () => new Date(0), publish: (...args) => {
			events.push(args);
		},
	});
	const access = () => createAccessRequest({ requireCredential: true, kind: 'write:account' }, { userId: 'alice', native: true });
	await expect(application.execute('set', access(), { key: 'key', value: 1 })).rejects.toThrow('save unavailable');
	expect(events).toEqual([]);
	fail = false;
	await application.execute('set', access(), { key: 'key', value: 1 });
	expect(events).toEqual([['alice', { scope: [], key: 'key', value: 1 }]]);
	await application.execute('set', access(), { key: 'key', value: 2, domain: 'app' });
	expect(events).toHaveLength(1);
});

test('all registry callbacks reproduce the fixed source sequence, including failed writes', async () => {
	let rows: RegistryRow[] = [], counter = 0, failure: string | undefined;
	const events: unknown[] = [];
	const matches = (row: RegistryRow, identity: object) => Object.entries(identity).every(([key, value]) => JSON.stringify(row[key as keyof RegistryRow]) === JSON.stringify(value));
	const application = createRegistry({
		readActor: async () => ({ isSuspended: false, isModerator: false, isAdministrator: false }),
		find: async identity => rows.filter(row => matches(row, identity)),
		all: async userId => rows.filter(row => row.userId === userId).map(({ scope, domain }) => ({ scope, domain })),
		keys: async identity => rows.filter(row => matches(row, identity)).map(item => item.key),
		save: async (row, existing) => {
			const operation = existing ? 'update' : 'insert';
			if (failure === operation) {
				throw Error(`${operation} unavailable`);
			}
			if (existing) {
				rows = rows.map(old => old.id === row.id ? { ...old, value: row.value, updatedAt: row.updatedAt } : old);
			} else {
				rows.push(structuredClone(row));
			}
		},
		remove: async identity => {
			if (failure === 'delete') {
				throw Error('delete unavailable');
			}
			rows = rows.filter(row => !matches(row, identity));
		},
		now: () => new Date('2026-12-03T00:00:00.000Z'), newId: () => `row${++counter}`,
		publish: (userId, body) => {
			events.push({ userId, type: 'registryUpdated', body });
		},
	});
	for (const [index, step] of corpus.steps.entries()) {
		failure = step.fail;
		const expected = source.observations[index];
		const operation = step.operation as RegistryOperation;
		const credential = step.tokenId ? { userId: step.userId, native: false as const, tokenId: step.tokenId, permissions: new Set(['read:account', 'write:account']) } : { userId: step.userId, native: true as const };
		const access = createAccessRequest(source.access[operation], credential);
		let result: unknown, error: unknown;
		try {
			result = await application.execute(operation, access, structuredClone(step.input));
		} catch (caught) {
			const value = caught as Error & { code?: string; id?: string; reason?: string };
			error = caught instanceof InputInvalid ? { code: 'INVALID_PARAM' } : value.code ? { code: value.code, id: value.id, message: value.message } : { message: value.message };
		}
		expect(error, step.id).toEqual(expected.error);
		if (!error) {
			expect(result == null ? 204 : 200, step.id).toBe(expected.status);
			if (result != null) {
				expect(JSON.parse(JSON.stringify(result)), step.id).toEqual(expected.value);
			}
		}
		expect(JSON.parse(JSON.stringify(rows)), step.id).toEqual(expected.rows);
		expect(events, step.id).toEqual(expected.events);
	}
});

test('all endpoint access requirements match the fixed upstream metadata', () => {
	const endpoints = createRegistryEndpoints({ execute: async () => undefined });
	expect(Object.fromEntries(endpoints.map(endpoint => [endpoint.name.slice('i/registry/'.length), endpoint.access]))).toEqual(source.access);
});
