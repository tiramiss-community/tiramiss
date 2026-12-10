/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { Ajv } from 'ajv';
import { expect, test } from 'vitest';
import { createUnassignRole, createAttemptEvaluation, RoleNotAssigned, RoleMemberNotFound, RoleMemberEditingDenied, RoleNotFound } from '../../../src/modules/role/public.js';
import { createRoleUnassignEndpoints } from '../../../src/http/role-api.js';
import { createAccessRequest } from '../../../src/modules/access/public.js';
import { atMs, role, user } from './fixtures.js';
import type { RoleDefinition, RoleUnassignScope } from '../../../src/modules/role/public.js';

const read = (name: string) => readFileSync(new URL(`../../fixtures/role-unassign/${name}`, import.meta.url), 'utf8');
const javascript = (text: string) => ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const endpoint = read('unassign.ts.txt');
const declarations = endpoint.slice(endpoint.indexOf('export const meta ='), endpoint.indexOf('@Injectable()')).replaceAll('export const', 'const');
const source = new Function(`${javascript(declarations)}; return { meta, paramDef };`)();
const roleRow: RoleDefinition = {
	...role(), name: 'target', description: '', color: null, iconUrl: null, isPublic: true, isExplorable: false,
	asBadge: false, preserveAssignmentOnMoveAccount: false, canEditMembersByModerator: true,
	displayOrder: 0, updatedAtMs: 0, lastUsedAtMs: 0,
};
const facts = { user: user({ userId: 'actor' }), instance: { rootUserId: 'actor', basePolicies: {} }, roles: [], assignments: [] };
const access = () => createAccessRequest({ requireCredential: true, requireModerator: true, kind: 'write:admin:roles' }, { userId: 'actor', native: true });

function setup(expiresAtMs: number | null, failure?: 'delete' | 'audit' | 'commit' | 'publish', readFinishedAtMs = atMs) {
	const assignment = { id: 'assignment', userId: 'target', roleId: 'manual', expiresAtMs };
	let present = true;
	let now = atMs;
	const audits: unknown[] = [];
	const events: unknown[] = [];
	const invalidated: string[] = [];
	let lastUsedAtMs = 0;
	const scope: RoleUnassignScope = {
		authorizationFacts: { read: async () => facts },
		roles: { getForUpdate: async id => id === 'manual' ? roleRow : null, touch: async (_, at) => {
			lastUsedAtMs = at;
		} },
		users: { read: async id => id === 'target' ? { username: 'target', host: null } : null },
		assignments: { read: async () => {
			now = readFinishedAtMs;
			return present ? assignment : null;
		}, delete: async () => {
			if (failure === 'delete') {
				throw new Error('storage failure');
			}
			present = false;
		} },
		auditLogs: { append: async entry => {
			if (failure === 'audit') {
				throw new Error('audit failure');
			}
			audits.push([{ id: entry.actorId }, 'unassignRole', entry.info]);
		} },
	};
	const unassign = createUnassignRole({ transactions: { run: async work => {
		const result = await work(scope);
		if (failure === 'commit') {
			throw new Error('unknown commit outcome');
		}
		return result;
	} }, invalidateAssignments: id => {
		invalidated.push(id);
	}, publish: async value => {
		if (failure === 'publish') {
			throw new Error('offline');
		}
		events.push(['userRoleUnassigned', { ...value, expiresAt: value.expiresAtMs === null ? null : new Date(value.expiresAtMs).toISOString(), expiresAtMs: undefined }]);
	}, clock: () => now });
	return { unassign, audits, events, invalidated, state: () => ({ present, lastUsedAtMs }), absent: () => {
		present = false;
	} };
}

function reference(expiresAtMs: number | null, failure?: 'delete') {
	class FixedDate extends Date {
		constructor() {
			super(atMs);
		}
	}
	const Reference = new Function('Date', `${javascript(read('RoleService.methods.ts.txt'))}; return RoleService;`)(FixedDate);
	const instance = new Reference();
	let present = true;
	let lastUsedAtMs = 0;
	const audits: unknown[] = [];
	const events: unknown[] = [];
	Object.assign(instance, {
		roleAssignmentsRepository: {
			findOneBy: async () => present ? { id: 'assignment', userId: 'target', roleId: 'manual', expiresAt: expiresAtMs === null ? null : new Date(expiresAtMs) } : null,
			delete: async () => {
				if (failure) {
					throw new Error('storage failure');
				}
				present = false;
			},
		},
		rolesRepository: { findOneByOrFail: async () => roleRow, update: async (_: string, value: { lastUsedAt: Date }) => {
			lastUsedAtMs = value.lastUsedAt.getTime();
		} },
		usersRepository: { findOneByOrFail: async () => ({ id: 'target', username: 'target', host: null }) },
		globalEventService: { publishInternalEvent: (type: string, value: unknown) => {
			events.push([type, JSON.parse(JSON.stringify(value))]);
		} },
		moderationLogService: { log: (...args: unknown[]) => {
			audits.push(args);
		} },
	});
	return { run: () => instance.unassign('target', 'manual', { id: 'actor' }), audits, events, state: () => ({ present, lastUsedAtMs }), absent: () => {
		present = false;
	} };
}

test('immutable source hashes, literal endpoint access and declared errors are preserved', () => {
	const manifest = JSON.parse(read('manifest.json'));
	expect(manifest.commit).toBe('8e07cf085adf7009583d234a208e30436f020e26');
	for (const [name, hash] of Object.entries(manifest.files)) {
		expect(createHash('sha256').update(read(name)).digest('hex')).toBe(hash);
	}
	const [actual] = createRoleUnassignEndpoints({ unassignRole: async () => {} });
	expect(actual.access).toEqual({ requireCredential: source.meta.requireCredential, requireModerator: source.meta.requireModerator, kind: source.meta.kind });
	for (const [error, name] of [[new RoleNotFound(), 'noSuchRole'], [new RoleMemberNotFound(), 'noSuchUser'], [new RoleMemberEditingDenied(), 'accessDenied']] as const) {
		expect(actual.errors?.(error)).toEqual(source.meta.errors[name]);
	}
	// The declared NOT_ASSIGNED is unused: a plain Error reaches ApiCallService's generic conversion.
	expect(actual.errors?.(new RoleNotAssigned())).toBeUndefined();
});

test.each([null, atMs + 1, atMs, atMs - 1])('expiry %s matches fixed service row, last-use, actor/info and internal event', async expiresAt => {
	const actual = setup(expiresAt);
	const pinned = reference(expiresAt);
	const expected = await pinned.run().then(() => 'success', () => 'error');
	const outcome = await actual.unassign(access(), { roleId: 'manual', userId: 'target' }, createAttemptEvaluation(atMs)).then(() => 'success', () => 'error');
	expect(outcome).toBe(expected);
	expect(actual.state()).toEqual(pinned.state());
	expect(actual.audits).toEqual(pinned.audits);
	expect(JSON.parse(JSON.stringify(actual.events))).toEqual(pinned.events);
	expect(actual.invalidated).toEqual(['target']);
});

test('absent and failed persistence produce neither audit nor events in either implementation', async () => {
	for (const failure of [undefined, 'delete'] as const) {
		const actual = setup(null, failure);
		const pinned = reference(null, failure);
		if (!failure) {
			actual.absent(); pinned.absent();
		}
		await expect(pinned.run()).rejects.toBeInstanceOf(Error);
		await expect(actual.unassign(access(), { roleId: 'manual', userId: 'target' }, createAttemptEvaluation(atMs))).rejects.toBeInstanceOf(Error);
		expect(actual.state()).toEqual(pinned.state());
		expect(actual.audits).toEqual(pinned.audits);
		expect(actual.events).toEqual(pinned.events);
		expect(actual.invalidated).toEqual([]);
	}
});

test('unconfirmed commit never invalidates or publishes; post-commit failure preserves success', async () => {
	const unknown = setup(null, 'commit');
	await expect(unknown.unassign(access(), { roleId: 'manual', userId: 'target' }, createAttemptEvaluation(atMs))).rejects.toThrow('unknown commit outcome');
	expect(unknown.events).toEqual([]);
	expect(unknown.invalidated).toEqual([]);
	const offline = setup(null, 'publish');
	await offline.unassign(access(), { roleId: 'manual', userId: 'target' }, createAttemptEvaluation(atMs));
	expect(offline.audits).toHaveLength(1);
	expect(offline.invalidated).toEqual(['target']);
});

test('fixed API catch converts the plain absent-assignment error through INTERNAL_ERROR', async () => {
	class ApiError extends Error {
		constructor(readonly definition: unknown, readonly info: unknown) {
			super();
		}
	}
	class AuthenticationError extends Error {}
	const method = read('ApiCallService.methods.ts.txt').replace('#onExecError', 'convert');
	const Reference = new Function('ApiError', 'AuthenticationError', 'randomUUID', `${javascript(`class ApiCall { ${method} }`)}; return ApiCall;`)(ApiError, AuthenticationError, () => 'generated-id');
	const converter = new Reference();
	Object.assign(converter, { logger: { write: () => {} }, telemetryService: { captureMessage: () => {} } });
	const pinned = reference(null);
	pinned.absent();
	const original = await pinned.run().catch((error: unknown) => error);
	expect(original).toBeInstanceOf(Error);
	expect(() => converter.convert({ name: 'admin/roles/unassign' }, {}, original, 'actor')).toThrow(ApiError);
	try {
		converter.convert({ name: 'admin/roles/unassign' }, {}, original, 'actor');
	} catch (error) {
		expect(error).toMatchObject({ definition: null, info: { e: { code: 'Error', message: '', id: 'generated-id' } } });
	}
});

test('same operation invalidates its already evaluated assignment-dependent privileges', async () => {
	const actual = setup(null);
	const evaluation = createAttemptEvaluation(atMs);
	const session = evaluation.openSession({
		readRoles: async () => [{ ...roleRow, isAdministrator: true }],
		readAssignments: async () => actual.state().present ? [{ id: 'assignment', userId: 'target', roleId: 'manual', expiresAtMs: null }] : [],
		readUserRoleFacts: async () => user({ userId: 'target' }),
		readInstanceRoleFacts: async () => ({ rootUserId: null, basePolicies: {} }),
	}, 1024);
	try {
		expect((await session.getPrivileges('target')).isAdministrator).toBe(true);
		await actual.unassign(access(), { roleId: 'manual', userId: 'target' }, evaluation);
		expect((await session.getPrivileges('target')).isAdministrator).toBe(false);
	} finally {
		evaluation.close();
	}
});

test.each([{}, { roleId: 'manual' }, { userId: 'target' }, { roleId: '!', userId: 'target' }, { roleId: 'manual', userId: null }, { roleId: 1, userId: 'target' }, [], null])('input %j has the literal upstream validation failure', async input => {
	const ajv = new Ajv({ useDefaults: true });
	ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);
	const validate = ajv.compile(source.paramDef);
	expect(validate(input)).toBe(false);
	const actual = setup(null);
	await expect(actual.unassign(access(), input, createAttemptEvaluation(atMs))).rejects.toMatchObject({ param: validate.errors![0].schemaPath, reason: validate.errors![0].message });
	expect(actual.audits).toEqual([]);
	expect(actual.events).toEqual([]);
});

test('expiry uses the service entry clock before an assignment read crosses its deadline', async () => {
	const actual = setup(atMs + 1, undefined, atMs + 2);
	await actual.unassign(access(), { roleId: 'manual', userId: 'target' }, createAttemptEvaluation(atMs));
	expect(actual.audits).toHaveLength(1);
	expect(actual.state()).toEqual({ present: false, lastUsedAtMs: atMs });
});
