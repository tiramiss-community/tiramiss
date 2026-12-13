/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { domainToASCII } from 'node:url';
import vm from 'node:vm';
import { Ajv } from 'ajv';
import semver from 'semver';
import ts from 'typescript';
import { IsNull, MoreThan, Not } from 'typeorm';
import { MiFollowing, MiInstance } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';

const source = '8e07cf085adf7009583d234a208e30436f020e26';
const operations = ['instances', 'show-instance', 'stats'] as const;
type Operation = typeof operations[number] | 'peers';

export interface SourceObservation {
	name: string;
	operation: Operation;
	input: Record<string, unknown>;
	moderator?: boolean;
	noHostRules?: boolean;
}

export function createInstanceSource(manager: EntityManager, readPolicy: (noHostRules: boolean) => Promise<unknown>) {
	const manifest: Record<string, string> = {};

	function read(path: string) {
		const bytes = execFileSync('git', ['show', `${source}:packages/backend/src/${path}`]);
		manifest[path] = createHash('sha256').update(bytes).digest('hex');
		return ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.ESNext, true);
	}

	function inSource<T>(code: string, bindings: object = {}): T {
		return vm.runInNewContext(ts.transpile(`(${code})`, { target: ts.ScriptTarget.ES2022 }), bindings) as T;
	}

	function find<T extends ts.Node>(node: ts.Node, match: (candidate: ts.Node) => candidate is T): T | undefined {
		return match(node) ? node : ts.forEachChild(node, child => find(child, match));
	}

	const escape = read('misc/sql-like-escape.ts');
	const escapeMethod = escape.statements.find(ts.isFunctionDeclaration)!;
	const sqlLikeEscape = inSource(escapeMethod.getText(escape).replace('export ', ''));
	const awaitFile = read('misc/prelude/await-all.ts');
	const awaitMethod = awaitFile.statements.find(ts.isFunctionDeclaration)!;
	const awaitAll = inSource(awaitMethod.getText(awaitFile).replace('export ', ''));
	const utility = read('core/UtilityService.ts');
	const packer = read('core/entities/InstanceEntityService.ts');
	const method = (file: ts.SourceFile, name: string) => {
		const node = file.statements.find(ts.isClassDeclaration)!.members.find(candidate => candidate.name?.getText(file) === name);
		assert(node && ts.isMethodDeclaration(node) && node.body);
		const parameters = node.parameters.map(parameter => parameter.name.getText(file)).join(', ');
		return inSource<(...args: unknown[]) => unknown>(`${node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.AsyncKeyword) ? 'async ' : ''}function (${parameters}) ${node.body.getText(file)}`, { domainToASCII, semver });
	};
	const utilityService = Object.fromEntries(['toPuny', 'isBlockedHost', 'isSilencedHost', 'isMediaSilencedHost', 'isDeliverSuspendedSoftware'].map(name => [name, method(utility, name)]));
	const instanceEntityService = { pack: method(packer, 'pack'), packMany: method(packer, 'packMany') };
	const bindings = { sqlLikeEscape, awaitAll, IsNull, MoreThan, Not };
	const endpoints = Object.fromEntries(operations.map(operation => {
		const file = read(`server/api/endpoints/federation/${operation}.ts`);
		const callback = find(file, (node): node is ts.CallExpression =>
			ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword);
		const declaration = find(file, (node): node is ts.VariableDeclaration =>
			ts.isVariableDeclaration(node) && node.name.getText(file) === 'paramDef');
		assert(callback && declaration?.initializer);
		return [operation, {
			handler: inSource<(this: object, input: object, me: object | null) => Promise<unknown>>(
				callback.arguments[2].getText(file).replace('async (ps, me) =>', 'async function (ps, me)'), bindings),
			validate: new Ajv({ useDefaults: true }).compile(inSource<object>(declaration.initializer.getText(file))),
		}];
	}));
	const api = read('server/api/ApiServerService.ts');
	const peersCall = find(api, (node): node is ts.CallExpression => ts.isCallExpression(node)
		&& node.arguments.length > 0 && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === '/v1/instance/peers');
	assert(peersCall);
	const peers = inSource<(this: object) => Promise<unknown>>(
		peersCall.arguments[1].getText(api).replace('async (request, reply) =>', 'async function ()'));
	const instancesRepository = manager.getRepository(MiInstance);
	const followingsRepository = manager.getRepository(MiFollowing);
	return {
		source, manifest,
		async observe({ operation, input, moderator, noHostRules }: SourceObservation) {
			const meta = await readPolicy(noHostRules === true);
			const actor = moderator === undefined ? null : { id: 'viewer' };
			const service = {
				utilityService: { ...utilityService, meta }, instancesRepository, followingsRepository,
				instanceEntityService: {
					...instanceEntityService, meta, utilityService: { ...utilityService, meta },
					roleService: { isModerator: async () => moderator === true },
				},
				metaService: { fetch: async () => meta },
			};
			if (operation === 'peers') {
				return { body: await peers.call(service) };
			}
			const parsed = structuredClone(input);
			const { validate, handler } = endpoints[operation];
			if (!validate(parsed)) {
				const error = validate.errors![0];
				assert(error.message);
				return { error: { param: error.schemaPath, reason: error.message } };
			}
			try {
				return { body: await handler.call(service, parsed, actor) };
			} catch (error) {
				if (typeof error === 'object' && error !== null && 'code' in error && error.code === '2201X') {
					return { databaseError: error.code };
				}
				throw error;
			}
		},
	};
}
