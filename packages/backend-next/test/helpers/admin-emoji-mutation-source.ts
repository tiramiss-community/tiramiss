/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { Ajv } from 'ajv';
import { In, IsNull } from 'typeorm';
import { MiDriveFile, MiEmoji } from 'backend-upstream/entities';
import manifest from '../fixtures/admin-emoji-mutations/manifest.json' with { type: 'json' };
import shared from '../fixtures/admin-emojis/manifest.json' with { type: 'json' };
import type { EntityManager } from 'typeorm';

type Operation = Exclude<keyof typeof manifest.files, 'image-types'>;
interface SourceError { message: string; code: string; id: string; kind?: string; httpStatusCode?: number }
interface Actor { id: string; root?: boolean; administrator?: boolean; policy?: boolean; isSuspended?: boolean; permission?: string[] }

class ApiError extends Error {
	constructor(readonly detail: SourceError, readonly info?: object) {
		super(detail.message);
	}
}

function tree(directory: string, name: string, sha: string) {
	const bytes = readFileSync(new URL(`../fixtures/${directory}/${name}.ts.txt`, import.meta.url));
	if (createHash('sha256').update(bytes).digest('hex') !== sha) {
		throw new Error(`Pinned emoji source drift: ${name}`);
	}
	return ts.createSourceFile(`${name}.ts`, bytes.toString(), ts.ScriptTarget.Latest, true);
}

function variable(file: ts.SourceFile, name: string) {
	return file.statements.filter(ts.isVariableStatement).flatMap(statement => statement.declarationList.declarations)
		.find(declaration => declaration.name.getText() === name)!.initializer!.getText();
}

function compile(code: string, bindings: Record<string, unknown> = {}) {
	const js = ts.transpileModule(`(${code})`, { compilerOptions: { target: ts.ScriptTarget.ES2022, alwaysStrict: false } }).outputText;
	return new Function(...Object.keys(bindings), `return ${js}`)(...Object.values(bindings));
}

function methods(file: ts.SourceFile, names: string[], receiver: object) {
	const members = file.statements.find(ts.isClassDeclaration)!.members.filter(ts.isMethodDeclaration);
	return Object.fromEntries(names.map(name => {
		const method = members.find(member => member.name.getText() === name)!;
		const isAsync = method.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.AsyncKeyword);
		return [name, compile(`${isAsync ? 'async ' : ''}function(${method.parameters.map(parameter => parameter.getText()).join(',')}) ${method.body!.getText()}`, { In, IsNull }).bind(receiver)];
	}));
}

function endpoint(operation: Operation) {
	const file = tree('admin-emoji-mutations', operation, manifest.files[operation].sha256);
	const ctor = file.statements.find(ts.isClassDeclaration)!.members.find(ts.isConstructorDeclaration)!;
	const superCall = ctor.body!.statements.find(ts.isExpressionStatement)!.expression as ts.CallExpression;
	const callback = superCall.arguments[2] as ts.ArrowFunction;
	const meta = compile(variable(file, 'meta'));
	const imageTypes = tree('admin-emoji-mutations', 'image-types', manifest.files['image-types'].sha256);
	const run = compile(`async function(${callback.parameters.map(parameter => parameter.getText()).join(',')}) ${callback.body.getText()}`, {
		meta, FILE_TYPE_IMAGE: compile(variable(imageTypes, 'FILE_TYPE_IMAGE')), ApiError,
	});
	const ajv = new Ajv({ useDefaults: true });
	ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);
	const validate = ajv.compile(compile(variable(file, 'paramDef')));
	return { meta, run, validate };
}

const endpoints = new Map(Object.keys(manifest.files)
	.filter(name => name !== 'image-types')
	.map(name => [name, endpoint(name as Operation)]));
const authorize = compile(`async function(ep, user, token) { ${tree('admin-emojis', 'access', shared.files.access.sha256).getFullText()} }`, { ApiError });

/** Runs the fixed endpoint and service methods with a separate real PostgreSQL database. */
export function createEmojiMutationSource(manager: EntityManager, nextId: () => string) {
	const emojis = manager.getRepository(MiEmoji);
	const events: unknown[] = [];
	const audits: unknown[] = [];
	let refreshes = 0;
	const packer = { emojisRepository: emojis };
	Object.assign(packer, methods(tree('admin-emojis', 'EmojiEntityService', shared.files.EmojiEntityService.sha256), ['packDetailed', 'packDetailedMany'], packer));
	const customEmojiService = {
		emojisRepository: Object.assign(emojis, { async insertOne(row: MiEmoji) {
			await emojis.insert(row);
			return emojis.findOneByOrFail({ id: row.id });
		} }),
		idService: { gen: nextId }, emojiEntityService: packer,
		localEmojisCache: { refresh: () => refreshes++ },
		globalEventService: { publishBroadcastStream: (type: string, body: object) => events.push({ type, body }) },
		moderationLogService: { log: (actor: Actor, type: string, info: object) => audits.push({ userId: actor.id, type, info }) },
	};
	Object.assign(customEmojiService, methods(tree('admin-emojis', 'CustomEmojiService', shared.files.CustomEmojiService.sha256),
		[
			'add', 'update', 'delete', 'deleteBulk', 'checkDuplicate', 'getEmojiById', 'getEmojiByName',
			'addAliasesBulk', 'removeAliasesBulk', 'setAliasesBulk', 'setCategoryBulk', 'setLicenseBulk',
		], customEmojiService));

	return {
		events, audits, get refreshes() {
			return refreshes;
		},
		async run(operation: Operation, input: object, actor: Actor | null) {
			const { meta, run, validate } = endpoints.get(operation)!;
			const params = structuredClone(input);
			try {
				await authorize.call({
					meta: { rootUserId: actor?.root ? actor.id : 'root' },
					roleService: {
						getUserRoles: async () => [{ isAdministrator: actor?.administrator }],
						getUserPolicies: async () => ({ canManageCustomEmojis: actor?.policy }),
					},
				}, { meta }, actor, actor?.permission === undefined ? null : { permission: actor.permission });
				if (!validate(params)) {
					const error = validate.errors![0];
					throw new ApiError({ message: 'Invalid param.', code: 'INVALID_PARAM', id: '3d81ceae-475f-4600-b2a8-2bc116157532' }, { param: error.schemaPath, reason: error.message });
				}
				const body = await run.call({ driveFilesRepository: manager.getRepository(MiDriveFile), customEmojiService, emojiEntityService: packer }, params, actor);
				return { status: body == null ? 204 : 200, body };
			} catch (error) {
				if (error instanceof ApiError) {
					const { httpStatusCode, kind = 'client', ...body } = error.detail;
					return { status: httpStatusCode ?? (kind === 'permission' ? 403 : 400), body: { error: { ...body, kind, ...(error.info ? { info: error.info } : {}) } } };
				}
				return { status: 500, body: { error: { code: 'INTERNAL_ERROR' } } };
			}
		},
	};
}
