/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { Brackets } from 'typeorm';
import { MiAnnouncement, MiAnnouncementRead } from 'backend-upstream/entities';
import { compileInput } from '../../src/modules/access/public.js';
import type { EntityManager } from 'typeorm';

const manifest = JSON.parse(readFileSync(new URL('../fixtures/announcement-admin-list/manifest.json', import.meta.url), 'utf8')) as { files: Record<string, { sha256: string }> };

function source(name: string) {
	const text = readFileSync(new URL(`../fixtures/announcement-admin-list/${name}.ts.txt`, import.meta.url), 'utf8');
	if (createHash('sha256').update(text).digest('hex') !== manifest.files[name].sha256) {
		throw new Error(`Pinned announcement source drift: ${name}`);
	}
	return ts.createSourceFile(`${name}.ts`, text, ts.ScriptTarget.Latest, true);
}

function find<T extends ts.Node>(file: ts.Node, predicate: (node: ts.Node) => node is T): T {
	let found: T | undefined;

	function visit(node: ts.Node) {
		if (predicate(node)) {
			found = node;
		}
		ts.forEachChild(node, visit);
	}

	visit(file);
	if (!found) {
		throw new Error('Pinned announcement source node missing');
	}
	return found;
}

function evaluate(text: string, bindings: Record<string, unknown> = {}) {
	const code = ts.transpileModule(`(${text})`, { compilerOptions: { target: ts.ScriptTarget.ES2022, alwaysStrict: false } }).outputText.replace(/;\s*$/, '');
	return new Function(...Object.keys(bindings), `return ${code}`)(...Object.values(bindings));
}

function variable(file: ts.SourceFile, name: string) {
	return find(file, (node): node is ts.VariableDeclaration => ts.isVariableDeclaration(node) && node.name.getText() === name).initializer!.getText();
}

/** Literal fixed endpoint and pagination, using actual repositories with explicit clock/ID codec. */
export function createAnnouncementAdminListSource(manager: EntityManager, now: number, ids: { newId(time: number): string; createdAtFromId(id: string): number }) {
	const file = source('list');
	const pagination = find(source('QueryService'), (node): node is ts.MethodDeclaration => ts.isMethodDeclaration(node) && node.name.getText() === 'makePaginationQuery');
	const call = find(file, (node): node is ts.CallExpression => ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword);
	const FixedDate = class extends Date {
		constructor(value?: number) {
			super(value ?? now);
		}
	};
	const receiver = {
		announcementsRepository: manager.getRepository(MiAnnouncement), announcementReadsRepository: manager.getRepository(MiAnnouncementRead),
		queryService: { makePaginationQuery: evaluate(`function(${pagination.parameters.map(p => p.getText()).join(',')}) ${pagination.body!.getText()}`).bind({ idService: { gen: ids.newId } }) },
		idService: { parse: (id: string) => ({ date: new Date(ids.createdAtFromId(id)) }) },
	};
	const handle = evaluate(`function() { return ${call.arguments[2].getText()}; }`, { Date: FixedDate, Brackets }).call(receiver);
	const validate = compileInput(evaluate(variable(file, 'paramDef')));
	return { call: async (input: object) => handle(validate(input), { id: 'moderator' }), meta: evaluate(variable(file, 'meta')) };
}
