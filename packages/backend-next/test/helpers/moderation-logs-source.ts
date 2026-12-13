/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Ajv } from 'ajv';
import { MiModerationLog } from 'backend-upstream/entities';
import ts from 'typescript';
import manifest from '../fixtures/moderation-logs/manifest.json' with { type: 'json' };
import shared from '../fixtures/admin-emojis/manifest.json' with { type: 'json' };
import type { EntityManager } from 'typeorm';
import type { createPinnedUserDetail } from './pinned-user-detail.js';

class SourceAccessError extends Error {
	constructor(readonly detail: { httpStatusCode?: number; kind?: string }) {
		super();
	}
}

function source(directory: string, name: string, sha256: string) {
	const bytes = readFileSync(new URL(`../fixtures/${directory}/${name}.ts.txt`, import.meta.url));
	if (createHash('sha256').update(bytes).digest('hex') !== sha256) {
		throw new Error(`Pinned moderation log source drift: ${name}`);
	}
	return ts.createSourceFile(`${name}.ts`, bytes.toString(), ts.ScriptTarget.Latest, true);
}

function compile(code: string, bindings: Record<string, unknown> = {}) {
	const output = ts.transpileModule(`(${code})`, { compilerOptions: { target: ts.ScriptTarget.ES2022, alwaysStrict: false } }).outputText;
	return new Function(...Object.keys(bindings), `return ${output}`)(...Object.values(bindings));
}

function declaration(file: ts.SourceFile, name: string) {
	return file.statements.filter(ts.isVariableStatement).flatMap(statement => statement.declarationList.declarations)
		.find(node => node.name.getText() === name)!.initializer!.getText();
}

function literal(name: keyof typeof manifest.files) {
	return source('moderation-logs', name, manifest.files[name].sha256);
}

function methods(file: ts.SourceFile, names: string[], bindings: Record<string, unknown>, receiver: object) {
	const members = file.statements.find(ts.isClassDeclaration)!.members.filter(ts.isMethodDeclaration);
	return Object.fromEntries(names.map(name => {
		const method = members.find(member => member.name.getText() === name)!;
		const async = method.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.AsyncKeyword);
		return [name, compile(`${async ? 'async ' : ''}function(${method.parameters.map(p => p.getText()).join(',')}) ${method.body!.getText()}`, bindings).bind(receiver)];
	}));
}

const endpoint = literal('endpoint');
const meta = compile(declaration(endpoint, 'meta'));
const constructor = endpoint.statements.find(ts.isClassDeclaration)!.members.find(ts.isConstructorDeclaration)!;
const call = constructor.body!.statements.find(ts.isExpressionStatement)!.expression as ts.CallExpression;
const sqlLikeEscape = compile(literal('sqlLikeEscape').statements.find(ts.isFunctionDeclaration)!.getText().replace('export ', ''));
const awaitAll = compile(literal('awaitAll').statements.find(ts.isFunctionDeclaration)!.getText().replace('export ', ''));
const run = compile(call.arguments[2].getText().replace(/^async \((.+?)\) =>/, 'async function($1)'), { sqlLikeEscape });
const access = source('admin-emojis', 'access', shared.files.access.sha256);
const authorize = compile(`async function(ep, user, token) { ${access.getFullText()} }`, { ApiError: SourceAccessError });
const ajv = new Ajv({ useDefaults: true });
ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);
const validate = ajv.compile(compile(declaration(endpoint, 'paramDef')));

export interface SourceModerationLogActor {
	id: string;
	isSuspended?: boolean;
	administrator?: boolean;
	permissions?: readonly string[];
}

export function createModerationLogsSource(
	manager: EntityManager,
	ids: { newId(date: number): string; createdAtFromId(id: string): number },
	userEntityService: ReturnType<typeof createPinnedUserDetail>,
	rootId: string,
) {
	const moderationLogsRepository = manager.getRepository(MiModerationLog);
	const idService = { gen: ids.newId, parse: (id: string) => ({ date: new Date(ids.createdAtFromId(id)) }) };
	const packer = { moderationLogsRepository, userEntityService, idService };
	const moderationLogEntityService = Object.assign(packer, methods(literal('packer'), ['pack', 'packMany'], { awaitAll }, packer));
	const queryMethods = source('admin-emojis', 'QueryService', shared.files.QueryService.sha256);
	const queryService = methods(queryMethods, ['makePaginationQuery'], {}, { idService });

	return {
		pack: moderationLogEntityService.pack as (src: string | { id: string; userId: string; type: string; info: object }, hint?: { packedUser: object }) => Promise<unknown>,
		packMany: moderationLogEntityService.packMany as (rows: { id: string; userId: string; type: string; info: object }[]) => Promise<unknown>,
		async call(input: object, actor: SourceModerationLogActor | null) {
			const params = structuredClone(input);
			try {
				await authorize.call({
					meta: { rootUserId: rootId },
					roleService: { getUserRoles: async () => [{ isAdministrator: actor?.administrator }] },
				}, { meta }, actor, actor?.permissions ? { permission: actor.permissions } : null);
			} catch (error) {
				if (!(error instanceof SourceAccessError)) {
					throw error;
				}
				const { httpStatusCode, kind = 'client', ...body } = error.detail;
				return { status: httpStatusCode ?? 403, body: { error: { ...body, kind } } };
			}
			if (!validate(params)) {
				const { schemaPath: param, message: reason } = validate.errors![0];
				return { status: 400, body: { error: {
					message: 'Invalid param.', code: 'INVALID_PARAM', kind: 'client',
					id: '3d81ceae-475f-4600-b2a8-2bc116157532', info: { param, reason },
				} } };
			}
			const body: unknown = await run.call({ moderationLogsRepository, queryService, moderationLogEntityService }, params, actor);
			return { status: 200, body };
		},
	};
}
