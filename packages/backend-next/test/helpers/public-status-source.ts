/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import sources from '../../../../docs/superpowers/compatibility/public-status/sources.json' with { type: 'json' };

type Endpoint = 'ping' | 'server-info' | 'get-online-users-count';

function source(name: keyof typeof sources.sources) {
	const text = readFileSync(new URL(`../fixtures/public-status/${name}.ts.txt`, import.meta.url), 'utf8');
	if (createHash('sha256').update(text).digest('hex') !== sources.sources[name].sha256) {
		throw new Error(`Pinned public status source drift: ${name}`);
	}
	return ts.createSourceFile(`${name}.ts`, text, ts.ScriptTarget.Latest, true);
}

function compile(expression: string, bindings: Record<string, unknown>) {
	const code = ts.transpileModule(`const compiled = (${expression});`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, alwaysStrict: false } }).outputText;
	return new Function(...Object.keys(bindings), `${code}; return compiled;`)(...Object.values(bindings));
}

export function publicStatusSourceMetadata(name: Endpoint) {
	const file = source(name);
	const meta = file.statements.filter(ts.isVariableStatement).flatMap(node => node.declarationList.declarations).find(node => node.name.getText() === 'meta')!;
	return compile(meta.initializer!.getText(), {});
}

/** Compile the literal pinned callback; clock, OS, systeminformation and repository are external bindings. */
export function publicStatusSource(name: Endpoint, receiver: object, bindings: Record<string, unknown>) {
	let callback: ts.Expression | undefined;

	function visit(node: ts.Node) {
		if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword) {
			callback = node.arguments[2];
		}
		ts.forEachChild(node, visit);
	}

	visit(source(name));
	return compile(`function() { return (${callback!.getText()}); }`, bindings).call(receiver) as () => Promise<unknown>;
}

export function publicStatusSourceConstants() {
	const declarations = source('const').statements.filter(ts.isVariableStatement).map(statement => statement.getText().replace(/^export /, '')).join('\n');
	return new Function(`${declarations}; return { MAX_NOTE_TEXT_LENGTH, DB_MAX_NOTE_TEXT_LENGTH, DB_MAX_IMAGE_COMMENT_LENGTH, USER_ONLINE_THRESHOLD, USER_ACTIVE_THRESHOLD, FILE_TYPE_IMAGE, FILE_TYPE_BROWSERSAFE };`)();
}

export function sourceOnlineStatus(user: { hideOnlineStatus: boolean; lastActiveDate: Date | null }, now: number) {
	const file = source('UserEntityService');
	const clazz = file.statements.find(ts.isClassDeclaration)!;
	const method = clazz.members.find(member => member.name?.getText() === 'getOnlineStatus') as ts.MethodDeclaration;
	return compile(`function(user) ${method.body!.getText()}`, { ...publicStatusSourceConstants(), Date: { now: () => now } })(user);
}
