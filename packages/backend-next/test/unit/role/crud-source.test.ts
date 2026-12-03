/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Ajv } from 'ajv';
import ts from 'typescript';
import { expect, test } from 'vitest';
import { createRoleCrud, createAttemptEvaluation, RoleNotFound } from '../../../src/modules/role/public.js';
import { createRoleCrudEndpoints } from '../../../src/http/role-api.js';
import { createAccessRequest } from '../../../src/modules/access/public.js';
import { roleSnapshot } from '../../../src/platform/database/role-update-audit.js';
import { atMs, user } from './fixtures.js';
import type { RoleCrudScope, RoleDefinition, RolePatch } from '../../../src/modules/role/public.js';

const read = (name: string) => readFileSync(new URL(`../../fixtures/role-crud/${name}`, import.meta.url), 'utf8');
const manifest = JSON.parse(read('manifest.json'));
const javascript = (text: string) => ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const source = Object.fromEntries(['create', 'delete', 'list'].map(name => {
	const text = read(`${name}.ts.txt`);
	const declarations = text.slice(text.indexOf('export const meta ='), text.indexOf('@Injectable()')).replaceAll('export const', 'const');
	return [name, new Function(`${javascript(declarations)}; return { meta, paramDef };`)()];
}));
const ajv = new Ajv({ useDefaults: true });
ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);
const validate = ajv.compile(source.create.paramDef);
const input = {
	name: '', description: '', color: null, iconUrl: null, target: 'manual', condFormula: { invalid: true },
	isPublic: false, isModerator: false, isAdministrator: false, asBadge: false,
	canEditMembersByModerator: false, displayOrder: 0, policies: { unknown: null },
};
const facts = { user: user({ userId: 'actor' }), instance: { rootUserId: 'actor', basePolicies: {} }, roles: [], assignments: [] };
const access = () => createAccessRequest({ requireAdmin: true, kind: 'write:admin:roles' }, { userId: 'actor', native: true });
const materialize = (patch: RolePatch): RoleDefinition => ({
	id: 'created', name: '', description: '', color: null, iconUrl: null,
	target: 'manual', condFormula: {}, policies: {}, isPublic: false, isModerator: false, isAdministrator: false,
	isExplorable: false, asBadge: false, preserveAssignmentOnMoveAccount: false, canEditMembersByModerator: false,
	displayOrder: 0, ...patch, updatedAtMs: atMs, lastUsedAtMs: atMs,
});

function setup() {
	let row = materialize({});
	const audits: unknown[] = [];
	const events: unknown[] = [];
	let failure = false;
	const scope: RoleCrudScope = {
		authorizationFacts: { read: async () => structuredClone(facts) },
		roles: {
			create: async patch => {
				row = materialize(patch);
				return { role: row, createdAtMs: atMs, assignedCount: 0 };
			},
			getForUpdate: async id => id === row.id ? row : null,
			delete: async () => {},
		},
		auditLogs: { append: async entry => {
 audits.push([{ id: entry.actorId }, entry.operation, { roleId: entry.role.id, role: roleSnapshot(entry.role) }]); 
} },
	};
	const application = createRoleCrud({
		transactions: { run: async work => {
			const result = await work(scope);
			if (failure) {
				throw new Error('commit outcome unknown');
			}
			return result;
		} },
		authorizationFacts: scope.authorizationFacts, roles: { listAdmin: async () => [] },
		changes: { invalidateLocal: () => {}, publish: async () => {} },
		publish: async (type, value) => {
 events.push([type, roleSnapshot(value)]); 
}, clock: () => atMs,
	});
	return { application, audits, events, failCommit: () => {
 failure = true; 
} };
}

test('pinned source byte hashes and endpoint access/error contracts remain fixed', () => {
	expect(manifest.commit).toBe('8e07cf085adf7009583d234a208e30436f020e26');
	for (const [name, hash] of Object.entries(manifest.files)) {
		expect(createHash('sha256').update(read(name)).digest('hex')).toBe(hash);
	}
	const unused = async (): Promise<never> => {
 throw new Error('not called'); 
};
	for (const endpoint of createRoleCrudEndpoints({ createRole: unused, deleteRole: unused, listAdminRoles: unused })) {
		const operation = endpoint.name.split('/').at(-1)!;
		const { requireCredential, requireAdmin, requireModerator, kind } = source[operation].meta;
		if (operation === 'delete') {
			expect(endpoint.errors?.(new RoleNotFound())).toEqual(source.delete.meta.errors.noSuchRole);
		}
		expect(endpoint.access).toEqual({ requireCredential, ...(requireAdmin ? { requireAdmin } : {}), ...(requireModerator ? { requireModerator } : {}), kind });
	}
});

test.each([
	input, { ...input, isExplorable: true, preserveAssignmentOnMoveAccount: true },
	{ ...input, target: 'conditional', condFormula: { type: 'isLocal' }, policies: {} },
	{ ...input, displayOrder: 1.5 }, { ...input, unknown: 'ignored' }, {},
	...Object.keys(input).map(key => Object.fromEntries(Object.entries(input).filter(([name]) => name !== key))),
	{ ...input, target: 'invalid' }, { ...input, condFormula: [] }, { ...input, policies: null }, { ...input, name: null },
])('create input %j matches literal upstream validation and snapshots', async value => {
	const fixture = structuredClone(value);
	const s = setup();
	if (!validate(fixture)) {
		await expect(s.application.createRole(access(), value, createAttemptEvaluation(atMs))).rejects.toMatchObject({ param: validate.errors![0].schemaPath, reason: validate.errors![0].message });
		expect(s.audits).toEqual([]);
		expect(s.events).toEqual([]);
		return;
	}
	const effects: unknown[] = [];
	const audit: unknown[] = [];
	class FixedDate extends Date {
		constructor() {
 super(atMs); 
}
	}
	const Reference = new Function('Date', `${javascript(read('RoleService.methods.ts.txt'))}; return ReferenceRoleService;`)(FixedDate);
	const pinned = new Reference();
	Object.assign(pinned, {
		idService: { gen: () => 'created' },
		rolesRepository: { insertOne: async (data: object) => ({ ...roleSnapshot(materialize({})), ...Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)) }), delete: async () => {} },
		globalEventService: { publishInternalEvent: (type: string, row: object) => effects.push([type, JSON.parse(JSON.stringify(row))]) },
		moderationLogService: { log: (...args: unknown[]) => audit.push(JSON.parse(JSON.stringify(args))) },
	});
	const expected = await pinned.create(fixture, { id: 'actor' });
	const actual = await s.application.createRole(access(), value, createAttemptEvaluation(atMs));
	expect(roleSnapshot(actual.role)).toEqual(JSON.parse(JSON.stringify(expected)));
	expect(s.events).toEqual(effects);
	expect(s.audits).toEqual(audit);
	await pinned.delete(expected, { id: 'actor' });
	await s.application.deleteRole(access(), { roleId: actual.role.id }, createAttemptEvaluation(atMs));
	expect(s.events).toEqual(effects);
	expect(s.audits).toEqual(audit);
});

test.each(['create', 'delete'] as const)('unknown commit outcome on %s prevents notifications', async operation => {
	const s = setup();
	s.failCommit();
	await expect(operation === 'create'
		? s.application.createRole(access(), input, createAttemptEvaluation(atMs))
		: s.application.deleteRole(access(), { roleId: 'created' }, createAttemptEvaluation(atMs))).rejects.toThrow('commit outcome unknown');
	expect(s.events).toEqual([]);
});
