/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';
import { Ajv } from 'ajv';
import { Brackets } from 'typeorm';
export const flashPin = '8e07cf085adf7009583d234a208e30436f020e26';
export function loadPinnedFlash() {
	const manifest: Record<string, string> = {};

	function source(path: string) {
		const bytes = execFileSync('git', ['show', `${flashPin}:${path}`], { cwd: new URL('../../../../', import.meta.url) });
		manifest[path] = createHash('sha256').update(bytes).digest('hex');
		return ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
	}

	const evaluate = (text: string, globals: object = {}) => vm.runInNewContext(ts.transpile(text, { target: ts.ScriptTarget.ES2022 }), { Brackets, ...globals });

	function method(file: ts.SourceFile, name: string, globals: object = {}) {
		const node = file.statements.find(ts.isClassDeclaration)!.members.find(n => n.name?.getText(file) === name) as ts.MethodDeclaration;
		return evaluate(`(${node.modifiers?.some(n => n.kind === ts.SyntaxKind.AsyncKeyword) ? 'async ' : ''}function(${node.parameters.map(p => p.getText(file)).join(',')}) ${node.body!.getText(file)})`, globals);
	}

	const escapeFile = source('packages/backend/src/misc/sql-like-escape.ts');
	const escapeNode = escapeFile.statements.find(ts.isFunctionDeclaration)!;
	const sqlLikeEscape = evaluate(`(function(${escapeNode.parameters.map(p => p.getText(escapeFile)).join(',')}) ${escapeNode.body!.getText(escapeFile)})`);
	const service = source('packages/backend/src/core/FlashService.ts');
	const methods = Object.fromEntries(['featured', 'search', 'myLikes'].map(name => [name, method(service, name, { sqlLikeEscape })]));
	const makePaginationQuery = method(source('packages/backend/src/core/QueryService.ts'), 'makePaginationQuery');
	const endpoints: Record<string, { meta: any; run: any; validate: ReturnType<Ajv['compile']> }> = {};
	for (const operation of ['like', 'unlike', 'featured', 'my', 'my-likes', 'search', 'users']) {
		const path = operation === 'users' ? 'users/flashs' : `flash/${operation}`;
		const file = source(`packages/backend/src/server/api/endpoints/${path}.ts`);
		const variables = file.statements.flatMap(n => ts.isVariableStatement(n) ? [...n.declarationList.declarations] : []);
		const meta = evaluate(`(${variables.find(n => n.name.getText(file) === 'meta')!.initializer!.getText(file)})`);
		const schema = evaluate(`(${variables.find(n => n.name.getText(file) === 'paramDef')!.initializer!.getText(file)})`);
		const ctor = file.statements.find(ts.isClassDeclaration)!.members.find(ts.isConstructorDeclaration)!;
		const superCall = ctor.body!.statements.find(n => ts.isExpressionStatement(n) && ts.isCallExpression(n.expression) && n.expression.expression.kind === ts.SyntaxKind.SuperKeyword) as ts.ExpressionStatement;
		const callback = (superCall.expression as ts.CallExpression).arguments[2] as ts.ArrowFunction;
		class ApiError extends Error {
			readonly code: string; readonly id: string; constructor(value: { code: string; message: string; id: string }) {
				super(value.message); this.code = value.code; this.id = value.id;
			}
		}
		const run = evaluate(`(async function(${callback.parameters.map(p => p.getText(file)).join(',')}) ${callback.body.getText(file)})`, { meta, ApiError });
		const ajv = new Ajv({ useDefaults: true }); ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);
		endpoints[operation] = { meta, run, validate: ajv.compile(schema) };
	}
	const pack = method(source('packages/backend/src/core/entities/FlashEntityService.ts'), 'pack');
	const packMany = method(source('packages/backend/src/core/entities/FlashEntityService.ts'), 'packMany');
	const packLike = method(source('packages/backend/src/core/entities/FlashLikeEntityService.ts'), 'pack');
	const packLikes = method(source('packages/backend/src/core/entities/FlashLikeEntityService.ts'), 'packMany');
	return { methods, endpoints, makePaginationQuery, pack, packMany, packLike, packLikes, manifest };
}
