/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { MiAd } from 'backend-upstream/entities';
import { compileInput } from '../../src/modules/access/public.js';
import type { EntityManager } from 'typeorm';

const manifest = JSON.parse(readFileSync(new URL('../fixtures/ad-admin/manifest.json', import.meta.url), 'utf8')) as { files: Record<string, { sha256: string }> };

function source(name: string) {
	const text = readFileSync(new URL(`../fixtures/ad-admin/${name}.ts.txt`, import.meta.url), 'utf8');
	if (createHash('sha256').update(text).digest('hex') !== manifest.files[name].sha256) {
		throw new Error(`Pinned ad source drift: ${name}`);
	}
	return ts.createSourceFile(`${name}.ts`, text, ts.ScriptTarget.Latest, true);
}

function evaluate(text: string, bindings: Record<string, unknown> = {}) {
	const code = ts.transpileModule(`(${text})`, { compilerOptions: { target: ts.ScriptTarget.ES2022, alwaysStrict: false } }).outputText.replace(/;\s*$/, '');
	return new Function(...Object.keys(bindings), `return ${code}`)(...Object.values(bindings));
}

function findNode<T extends ts.Node>(file: ts.Node, predicate: (node: ts.Node) => node is T): T {
	let found: T | undefined;

	function visit(node: ts.Node) {
		if (predicate(node)) {
			found = node;
		}
		ts.forEachChild(node, visit);
	}

	visit(file);
	if (!found) {
		throw new Error('Pinned source node missing');
	}
	return found;
}

function variable(file: ts.SourceFile, name: string) {
	return findNode(file, (node): node is ts.VariableDeclaration => ts.isVariableDeclaration(node) && node.name.getText() === name).initializer!.getText();
}

export class AdSourceError extends Error {
	constructor(readonly body: { code: string; id: string }) {
		super(body.code);
	}
}

/** Literal pinned callbacks and pagination/insert methods, bound to actual PostgreSQL repositories. */
export function createAdSource(manager: EntityManager, id: string, atMs: number, idFromDate: (time: number) => string) {
	const repository = manager.getRepository(MiAd);
	const insert = findNode(source('miRepository'), (node): node is ts.MethodDeclaration => ts.isMethodDeclaration(node) && node.name.getText() === 'insertOne');
	const pagination = findNode(source('QueryService'), (node): node is ts.MethodDeclaration => ts.isMethodDeclaration(node) && node.name.getText() === 'makePaginationQuery');
	const logs: { actorId: string; type: string; info: object }[] = [];
	const FixedDate = class extends Date {
		constructor(value?: number) {
			super(value ?? atMs);
		}
	};
	const receiver = {
		adsRepository: Object.assign(repository, { insertOne: evaluate(`async function(${insert.parameters.map(p => p.getText()).join(',')}) ${insert.body!.getText()}`).bind(repository) }),
		idService: { gen: () => id },
		queryService: { makePaginationQuery: evaluate(`function(${pagination.parameters.map(p => p.getText()).join(',')}) ${pagination.body!.getText()}`).bind({ idService: { gen: idFromDate } }) },
		moderationLogService: { log(actor: { id: string }, type: string, info: object) {
			logs.push({ actorId: actor.id, type, info });
		} },
	};
	const endpoints = Object.fromEntries(['create', 'update', 'delete', 'list'].map(name => {
		const file = source(name);
		const call = findNode(file, (node): node is ts.CallExpression => ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword);
		const factory = evaluate(`function() { return ${call.arguments[2].getText()}; }`, { Date: FixedDate, ApiError: AdSourceError, meta: evaluate(variable(file, 'meta')) });
		return [name, { handle: factory.call(receiver), validate: compileInput(evaluate(variable(file, 'paramDef'))) }];
	}));
	return { logs, async call(operation: string, input: object, actorId: string) {
		return endpoints[operation].handle(endpoints[operation].validate(input), { id: actorId });
	} };
}

export async function adSourceAccess(facts: { root: boolean; moderator: boolean; administrator: boolean; suspended: boolean; permissions: string[] | null }, operation: string) {
	const block = source('access').getFullText();
	const meta = evaluate(variable(source(operation), 'meta'));
	const receiver = { meta: { rootUserId: facts.root ? 'actor' : 'root' }, roleService: { getUserRoles: async () => [{ isModerator: facts.moderator, isAdministrator: facts.administrator }] } };
	try {
		await evaluate(`async function(ep, user, token) { ${block} }`, { ApiError: AdSourceError }).call(receiver, { meta }, { id: 'actor', isSuspended: facts.suspended }, facts.permissions === null ? null : { permission: facts.permissions });
		return null;
	} catch (error) {
		if (error instanceof AdSourceError) {
			return error.body;
		}
		throw error;
	}
}
