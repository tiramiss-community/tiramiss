/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Ajv } from 'ajv';
import ts from 'typescript';
import { Brackets } from 'typeorm';
import { MiBlocking, MiFollowing, MiMuting, MiNote, MiRole, MiRoleAssignment, MiUserProfile } from 'backend-upstream/entities';
import type { MiMeta, MiUser } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';

const directory = new URL('../../../../docs/superpowers/compatibility/note-search-sql/', import.meta.url);
const repository = new URL('../../../../', import.meta.url);

type Constructor<T = object> = new (...args: unknown[]) => T;
type Body = { id: string }[] | { error: { code: string; id: string; message: string; kind: string; info?: { e?: { code: string; message: string } } } };
type SourceEndpoint = { exec(input: unknown, viewer: MiUser | null, token: { permission: string[] } | null): Promise<Body> };

export function loadNoteSearchSource() {
	const manifest = JSON.parse(readFileSync(new URL('source-inputs.json', directory), 'utf8')) as { upstream: string; files: Record<string, string> };
	assert.equal(manifest.upstream, '8e07cf085adf7009583d234a208e30436f020e26');

	function source(file: string) {
		const path = `packages/backend/src/${file}`;
		const bytes = execFileSync('git', ['show', `${manifest.upstream}:${path}`], { cwd: repository });
		assert.equal(createHash('sha256').update(bytes).digest('hex'), manifest.files[path], path);
		return ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
	}

	const globals: Record<string, unknown> = {
		Brackets, _Ajv: { default: Ajv }, DI: {}, randomUUID,
		Inject: () => () => {}, Injectable: () => () => {}, bindThis: () => {},
		AuthenticationError: class AuthenticationError extends Error {},
	};

	function evaluate(code: string) {
		const out: Record<string, unknown> = {};
		const javascript = ts.transpileModule(code, { compilerOptions: {
			module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true,
		} }).outputText;
		new Function('exports', ...Object.keys(globals), javascript)(out, ...Object.values(globals));
		return out;
	}

	function load(file: string) {
		const parsed = source(file);
		return evaluate(parsed.statements.filter(node => !ts.isImportDeclaration(node)).map(node => node.getText(parsed)).join('\n'));
	}

	for (const file of ['misc/normalize-for-search.ts', 'misc/safe-for-sql.ts', 'misc/sql-like-escape.ts', 'server/api/error.ts', 'server/api/endpoint-base.ts']) {
		Object.assign(globals, load(file));
	}

	function classMembers(file: ts.SourceFile, names: string[]) {
		const members = file.statements.find(ts.isClassDeclaration)!.members;
		return names.map(name => {
			const member = members.find(member => member.name?.getText(file) === name);
			assert.ok(member, name);
			return member.getText(file);
		}).join('\n');
	}

	const role = source('core/RoleService.ts');
	const defaults = role.statements.find(node => ts.isVariableStatement(node)
		&& node.declarationList.declarations.some(decl => decl.name.getText(role) === 'DEFAULT_POLICIES'));
	assert.ok(defaults);
	const { RoleProbe } = evaluate(`${defaults.getText(role)}\nexport class RoleProbe { ${classMembers(role, ['getUserPolicies'])} }`) as { RoleProbe: Constructor };
	const call = source('server/api/ApiCallService.ts');
	const { ApiProbe } = evaluate(`export class ApiProbe {
		${classMembers(call, ['call', 'send', '#onExecError', '#sendApiError'])}
		async respond(endpoint, viewer, token, input, reply) {
			try {
				this.send(reply, await this.call(endpoint, viewer, token, input, null, { method: 'POST', headers: {} }));
			} catch (error) {
				this.#sendApiError(reply, error);
			}
		}
	}`) as { ApiProbe: Constructor<{ respond(...args: unknown[]): Promise<void> }> };

	const { SearchService } = load('core/SearchService.ts') as { SearchService: Constructor };
	const { QueryService } = load('core/QueryService.ts') as { QueryService: Constructor };
	const { default: Fulltext, meta: fulltextMeta, paramDef: fulltextParams } = load('server/api/endpoints/notes/search.ts') as { default: Constructor<SourceEndpoint>; meta: object; paramDef: object };
	const { default: Tags, meta: tagsMeta, paramDef: tagsParams } = load('server/api/endpoints/notes/search-by-tag.ts') as { default: Constructor<SourceEndpoint>; meta: object; paramDef: object };

	return (manager: EntityManager, meta: MiMeta, newId: (date: number) => string, provider?: string) => {
		const id = { gen: newId };
		const notes = manager.getRepository(MiNote);
		const query = new QueryService(manager.getRepository(MiUserProfile), manager.getRepository(MiFollowing),
			null, manager.getRepository(MiBlocking), null, manager.getRepository(MiMuting), null, meta, id);
		const config = { fulltextSearch: { provider }, maxFileSize: Infinity, disableRateLimit: true };
		const logger = { info() {}, write() {} };
		const search = new SearchService(config, null, notes, null, query, id, { getLogger: () => logger }, meta);
		const roles = Object.assign(new RoleProbe(), {
			meta, config,
			async getUserRoles(userId: string) {
				const assignments = await manager.getRepository(MiRoleAssignment).findBy({ userId });
				const all = await manager.getRepository(MiRole).find();
				return all.filter(role => assignments.some(a => a.roleId === role.id && (!a.expiresAt || a.expiresAt.getTime() > Date.now())));
			},
		});
		const pack = { packMany: (rows: MiNote[]) => rows.map(row => ({ id: row.id })) };
		const api = Object.assign(new ApiProbe(), { config, logger, meta, roleService: roles, telemetryService: { captureMessage() {} } });
		const endpoints = {
			search: { endpoint: new Fulltext(pack, search, roles, id), meta: fulltextMeta, params: fulltextParams },
			'search-by-tag': { endpoint: new Tags(notes, pack, query), meta: tagsMeta, params: tagsParams },
		};
		return async (name: keyof typeof endpoints, input: unknown, viewer: MiUser | null, token: { permission: string[] } | null) => {
			let status = 200;
			let body: Body | undefined;
			const reply = { code(value: number) {
				status = value;
			}, header() {}, send(value: Body) {
				body = value;
			} };
			const { endpoint, meta, params } = endpoints[name];
			await api.respond({ name: `notes/${name}`, meta, params, exec: endpoint.exec }, viewer, token, structuredClone(input), reply);
			assert.ok(body);
			return { status, body };
		};
	};
}
