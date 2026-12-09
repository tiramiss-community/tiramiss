/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';
import { Ajv } from 'ajv';
import manifest from '../fixtures/gallery-lists/manifest.json' with { type: 'json' };
export function loadPinnedGalleryLists() {
	const observed: Record<string, string> = {};

	function source(path: string) {
		const full = `packages/backend/src/${path}` as keyof typeof manifest.files;
		const entry = manifest.files[full];
		const bytes = readFileSync(new URL(`../fixtures/gallery-lists/${entry.fixture}`, import.meta.url));
		const digest = createHash('sha256').update(bytes).digest('hex');
		if (digest !== entry.sha256) {
			throw Error(`Pinned source changed: ${path}`);
		}
		observed[full] = digest;
		return ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
	}

	const evaluate = (text: string, globals: object = {}) => vm.runInNewContext(ts.transpile(text, { target: ts.ScriptTarget.ES2022 }), { Date, awaitAll: async (value: Record<string, unknown>) => Object.fromEntries(await Promise.all(Object.entries(value).map(async ([key, item]) => [key, await item]))), ...globals });

	function method(file: ts.SourceFile, name: string, globals: object = {}) {
		const node = file.statements.find(ts.isClassDeclaration)!.members.find(n => n.name?.getText(file) === name) as ts.MethodDeclaration;
		return evaluate(`(${node.modifiers?.some(n => n.kind === ts.SyntaxKind.AsyncKeyword) ? 'async ' : ''}function(${node.parameters.map(p => p.getText(file)).join(',')}) ${node.body!.getText(file)})`, globals);
	}

	const endpoints: Record<string, { meta: any; run: any; validate: ReturnType<Ajv['compile']> }> = {};
	const paths = { like: 'gallery/posts/like', unlike: 'gallery/posts/unlike', featured: 'gallery/featured', popular: 'gallery/popular', posts: 'gallery/posts', likes: 'i/gallery/likes', my: 'i/gallery/posts', users: 'users/gallery/posts' };
	for (const [operation, path] of Object.entries(paths)) {
		const file = source(`server/api/endpoints/${path}.ts`);
		const variables = file.statements.flatMap(n => ts.isVariableStatement(n) ? [...n.declarationList.declarations] : []);
		const meta = evaluate(`(${variables.find(n => n.name.getText(file) === 'meta')!.initializer!.getText(file)})`);
		const schema = evaluate(`(${variables.find(n => n.name.getText(file) === 'paramDef')!.initializer!.getText(file)})`);
		const ctor = file.statements.find(ts.isClassDeclaration)!.members.find(ts.isConstructorDeclaration)!;
		const call = ctor.body!.statements.find(n => ts.isExpressionStatement(n) && ts.isCallExpression(n.expression) && n.expression.expression.kind === ts.SyntaxKind.SuperKeyword) as ts.ExpressionStatement;
		const callback = (call.expression as ts.CallExpression).arguments[2] as ts.ArrowFunction;
		class ApiError extends Error {
			constructor(readonly details: { code: string; id: string; message: string }) {
				super(details.message); Object.assign(this, details); 
			}
		}
		const run = evaluate(`(async function(${callback.parameters.map(p => p.getText(file)).join(',')}) ${callback.body.getText(file)})`, { meta, ApiError, GALLERY_POSTS_RANKING_WINDOW: 259200000 });
		const ajv = new Ajv({ useDefaults: true }); ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);
		endpoints[operation] = { meta, run, validate: ajv.compile(schema) };
	}
	const feature = source('core/FeaturedService.ts');
	const ranking: Record<string, any> = Object.fromEntries(['getCurrentWindow', 'getRankingOf', 'updateRankingOf', 'getGalleryPostsRanking', 'updateGalleryPostsRanking'].map(name => [name, method(feature, name, { featuredEpoc: Date.parse('2023-01-01T00:00:00Z'), GALLERY_POSTS_RANKING_WINDOW: 259200000 })]));
	const post = source('core/entities/GalleryPostEntityService.ts');
	const like = source('core/entities/GalleryLikeEntityService.ts');
	return { endpoints, ranking, makePaginationQuery: method(source('core/QueryService.ts'), 'makePaginationQuery'), pack: method(post, 'pack'), packMany: method(post, 'packMany'), packLike: method(like, 'pack'), packLikes: method(like, 'packMany'), observed, manifest };
}
