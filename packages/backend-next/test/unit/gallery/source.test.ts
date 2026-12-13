/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';
import { Ajv } from 'ajv';
import { expect, test } from 'vitest';
import { createGallery, type GalleryRow } from '../../../src/modules/gallery/public.js';
import { createAccessRequest } from '../../../src/modules/access/public.js';
import manifest from '../../fixtures/gallery/manifest.json' with { type: 'json' };
const evaluate = (text: string, globals: object = {}) => vm.runInNewContext(ts.transpile(text, { target: ts.ScriptTarget.ES2022 }), globals);

function source(name: string) {
	const bytes = readFileSync(new URL(`../../fixtures/gallery/${name}.ts.txt`, import.meta.url));
	const path = Object.keys(manifest.files).find(path => path.endsWith(`/${name}.ts`))!;
	expect(createHash('sha256').update(bytes).digest('hex')).toBe(manifest.files[path as keyof typeof manifest.files]);
	return ts.createSourceFile(name, bytes.toString(), ts.ScriptTarget.Latest, true);
}

function pinned(operation: string) {
	const file = source(operation);
	const declarations = file.statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : []);
	const variable = (name: string) => evaluate(`(${declarations.find(node => node.name.getText(file) === name)!.initializer!.getText(file)})`, { ms: () => 3600000 });
	const meta = variable('meta');
	const ajv = new Ajv({ useDefaults: true });
	ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);
	const validate = ajv.compile(variable('paramDef'));
	const ctor = file.statements.find(ts.isClassDeclaration)!.members.find(ts.isConstructorDeclaration)!;
	const call = ctor.body!.statements.find(node => ts.isExpressionStatement(node) && ts.isCallExpression(node.expression) && node.expression.expression.kind === ts.SyntaxKind.SuperKeyword) as ts.ExpressionStatement;
	const callback = (call.expression as ts.CallExpression).arguments[2] as ts.ArrowFunction;
	class ApiError extends Error {
		code: string;
		id: string;
		constructor(error: {
			message: string;
			code: string;
			id: string;
		}) {
			super(error.message);
			this.code = error.code;
			this.id = error.id;
		}
	}
	const run = evaluate(`(async function(${callback.parameters.map(p => p.getText(file)).join(',')}) ${callback.body.getText(file)})`, { meta, ApiError, MiGalleryPost: class {
			constructor(value: object) {
				Object.assign(this, value);
			}
		}, Date: class extends Date {
			constructor(value: any = 1000) {
				super(value);
			}
		} });
	return { run, validate };
}

const file = source('GalleryPostEntityService');
const method = file.statements.find(ts.isClassDeclaration)!.members.find(node => node.name?.getText(file) === 'pack') as ts.MethodDeclaration;
const pack = evaluate(`(async function(${method.parameters.map(p => p.getText(file)).join(',')}) ${method.body!.getText(file)})`, { awaitAll: async (value: Record<string, unknown>) => Object.fromEntries(await Promise.all(Object.entries(value).map(async ([key, value]) => [key, await value]))) });
const initial: GalleryRow = { id: 'post', userId: 'alice', updatedAt: new Date(0), title: 'old', description: 'description', fileIds: ['file', 'gone'], isSensitive: true, likedCount: 2, tags: ['tag'] };
const cases = [
	['create', { title: 'new', fileIds: ['foreign', 'file', 'missing'] }], ['create', { title: 'new', fileIds: ['foreign'] }], ['create', { title: 'new', fileIds: ['file'], description: null, isSensitive: true }],
	['update', { postId: 'post' }], ['update', { postId: 'post', description: null, fileIds: ['file', 'missing'] }], ['update', { postId: 'post', title: 'changed' }, 'bob'], ['update', { postId: 'missing' }],
	['show', { postId: 'post' }, null], ['show', { postId: 'post' }, 'bob'], ['show', { postId: 'missing' }], ['delete', { postId: 'post' }], ['delete', { postId: 'post' }, 'moderator'], ['delete', { postId: 'post' }, 'bob'], ['delete', { postId: 'missing' }],
	['delete', { postId: 'post' }, 'moderator', 'moderator-owner'],
	['delete', { postId: 'post' }, 'moderator', 'delete-failure'],
	['delete', { postId: 'post' }, 'moderator', 'owner-lookup-failure'],
] as const;
for (const [index, [operation, input, selected, scenario]] of cases.entries()) {
	test(`literal source endpoint, packer, persistence and audit ${index}: ${operation}`, async () => {
		const actor = selected === undefined ? 'alice' : selected;

		async function observe(upstream: boolean) {
			let rows = [structuredClone(initial)];
			if (scenario === 'moderator-owner') {
				rows[0].userId = 'moderator';
			}
			const audits: unknown[] = [];
			const find = async (id: string) => rows.find(row => row.id === id) ?? null;
			const insert = async (value: any) => {
				const saved = { ...value, description: value.description ?? null, likedCount: 0, tags: [] };
				rows.push(saved);
				return saved;
			};
			const update = async (id: string, userId: string, change: any) => {
				rows = rows.map(row => row.id === id && row.userId === userId ? { ...row, ...Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined)) } : row);
			};
			const remove = async (id: string) => {
				if (scenario === 'delete-failure') {
					throw new Error('delete unavailable');
				}
				rows = rows.filter(row => row.id !== id);
			};
			const ownerUsername = async () => {
				if (scenario === 'owner-lookup-failure') {
					throw new Error('owner unavailable');
				}
				return 'gallery_author';
			};
			const ownedFiles = async (ids: string[], userId: string) => ids.filter(id => id === 'file' && userId === 'alice');
			const files = (ids: string[]) => ids.filter(id => id === 'file').map(id => ({ id }));
			let result: unknown, error: unknown;
			try {
				if (upstream) {
					const endpoint = pinned(operation);
					const ps = structuredClone(input);
					if (!endpoint.validate(ps)) {
						throw Error('invalid input');
					}
					const posts = { insertOne: insert, findOneBy: ({ id }: any) => find(id), findOneByOrFail: async ({ id }: any) => {
							const row = await find(id);
							if (!row) {
								throw new Error();
							}
							return row;
						}, update: ({ id, userId }: any, change: any) => update(id, userId, change), delete: remove };
					const packContext = { galleryPostsRepository: posts, idService: { parse: () => ({ date: new Date(0) }) }, userEntityService: { pack: async (id: string) => ({ id }) }, driveFileEntityService: { packManyByIds: async (ids: string[]) => files(ids) }, galleryLikesRepository: { exists: async ({ where }: any) => where.userId === 'bob' } };
					result = await endpoint.run.call({ galleryPostsRepository: posts, driveFilesRepository: { findOneBy: async ({ id, userId }: any) => id === 'file' && userId === 'alice' ? { id } : null }, galleryPostEntityService: { pack: (row: GalleryRow, me: any) => pack.call(packContext, row, me) }, idService: { gen: () => 'newpost' }, roleService: { isModerator: async () => actor === 'moderator' }, usersRepository: { findOneByOrFail: async () => ({ username: await ownerUsername() }) }, moderationLogService: { log: (me: { id: string }, type: string, info: object) => audits.push({ actorId: me.id, type, info }) } }, ps, actor ? { id: actor } : null);
				} else {
					const application = createGallery({ find, insert, update, delete: remove, ownedFiles, load: async (row, viewer) => ({ user: { id: row.userId }, files: files(row.fileIds), ...(viewer ? { isLiked: viewer === 'bob' } : {}) }), readActor: async () => ({ isSuspended: false, isModerator: actor === 'moderator', isAdministrator: false, movedToUri: null, rateLimitFactor: 1 }), limit: async () => { }, newId: () => 'newpost', now: () => 1000, createdAtFromId: () => 0, ownerUsername, audit: ({ actorId, type, info }) => {
							audits.push({ actorId, type, info });
						} });
					result = await application[operation](createAccessRequest({ requireCredential: operation !== 'show', ...(operation !== 'show' ? { kind: 'write:gallery' } : {}) }, actor ? { userId: actor, native: true } : null), structuredClone(input), 0);
				}
			} catch (caught) {
				const e = caught as Error & {
					code?: string;
					id?: string;
				};
				error = e.code ? { code: e.code, id: e.id } : { message: e.message };
			}
			return JSON.parse(JSON.stringify({ result, error, rows, audits }));
		}

		expect(await observe(false)).toEqual(await observe(true));
	});
}
