/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';
import observations from '../../../../docs/superpowers/compatibility/user-list-browse/observations.json' with { type: 'json' };
import type { MiUserList, MiUserListFavorite } from 'backend-upstream/entities';
import type { Repository } from 'typeorm';

interface SourceContext {
	userListsRepository: Repository<MiUserList>;
	userListFavoritesRepository: Repository<MiUserListFavorite>;
	idService: { gen(): string };
}

export function loadPinnedListFavorite() {
	const path = 'packages/backend/src/server/api/endpoints/users/lists/favorite.ts';
	const bytes = execFileSync('git', ['show', `${observations.upstreamCommit}:${path}`]);
	if (createHash('sha256').update(bytes).digest('hex') !== observations.manifest.find(row => row.path === path)!.sha256) {
		throw Error('Pinned favorite source identity changed');
	}
	const source = ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
	const variables = source.statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : []);
	const meta = variables.find(node => node.name.getText(source) === 'meta')!.initializer!.getText(source);
	const constructor = source.statements.find(ts.isClassDeclaration)!.members.find(ts.isConstructorDeclaration)!;
	const statement = constructor.body!.statements.find(node => ts.isExpressionStatement(node) && ts.isCallExpression(node.expression) && node.expression.expression.kind === ts.SyntaxKind.SuperKeyword) as ts.ExpressionStatement;
	const callback = (statement.expression as ts.CallExpression).arguments[2] as ts.ArrowFunction;
	class ApiError extends Error {
		constructor(readonly meta: { message: string; code: string; id: string }) {
			super(meta.message);
		}
	}
	const script = `const meta = ${meta}; (async function(${callback.parameters.map(node => node.getText(source)).join(',')}) ${callback.body.getText(source)})`;
	return vm.runInNewContext(ts.transpile(script, { target: ts.ScriptTarget.ES2022 }), { ApiError }) as (this: SourceContext, input: { listId: string }, actor: { id: string }) => Promise<void>;
}
