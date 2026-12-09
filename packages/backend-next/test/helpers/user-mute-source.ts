/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { compileChannelMuteSource } from './channel-mute-source.js';
const manifest = JSON.parse(readFileSync(new URL('../fixtures/user-mute/manifest.json', import.meta.url), 'utf8'));
export function userMuteSource(name: string) {
	const text = readFileSync(new URL(`../fixtures/user-mute/${name}.ts.txt`, import.meta.url), 'utf8');
	if (createHash('sha256').update(text).digest('hex') !== manifest.files[name].sha256) {
		throw new Error(`Pinned user mute source drift: ${name}`);
	}
	return ts.createSourceFile(`${name}.ts`, text, ts.ScriptTarget.Latest, true);
}
export function userMuteEndpoint(name: string, receiver: object, now: number) {
	const file = userMuteSource(name);
	let callback: ts.Expression | undefined;

	function visit(node: ts.Node) {
		if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword) {
			callback = node.arguments[2];
		}
		ts.forEachChild(node, visit);
	}

	visit(file);
	const meta = file.statements
		.filter(ts.isVariableStatement)
		.flatMap((node) => node.declarationList.declarations)
		.find((node) => node.name.getText() === 'meta')!.initializer!;
	class ApiError extends Error {
		constructor(body: { code: string; id: string; message: string }) {
			super(body.message);
			Object.assign(this, body);
		}
	}
	class FixedDate extends Date {
		static now() {
			return now;
		}
	}
	return compileChannelMuteSource(
		callback!.getText(),
		{ meta: compileChannelMuteSource(meta.getText(), { ms: () => 3600000 }), ApiError, Date: FixedDate },
		receiver,
	) as (params: object, actor: { id: string }) => Promise<void>;
}
export function userMuteService(name: string, receiver: object, bindings: Record<string, unknown> = {}) {
	const file = userMuteSource(name);
	const declaration = file.statements.find(ts.isClassDeclaration)!;
	const result: Record<string, (...args: unknown[]) => Promise<void>> = {};
	for (const operation of ['mute', 'unmute']) {
		const method = declaration.members.find((node) => node.name?.getText() === operation) as ts.MethodDeclaration;
		result[operation] = compileChannelMuteSource(
			`async function(${method.parameters.map((node) => node.getText()).join(',')}) ${method.body!.getText()}`,
			bindings,
		).bind(receiver);
	}
	return result;
}
