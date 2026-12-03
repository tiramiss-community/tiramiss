/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';
import { Ajv } from 'ajv';
import { MoreThan } from 'typeorm';
import Limiter from 'ratelimiter';
import IPCIDR from 'ip-cidr';
import { MiBubbleGameRecord } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';
import type { Redis } from 'ioredis';
export class SourceBubbleError extends Error {
	readonly code: string;
	readonly id: string;
	readonly status: number;
	constructor(meta: { message: string; code: string; id: string; httpStatusCode?: number; kind?: string }, readonly info?: object) {
		super(meta.message); this.code = meta.code; this.id = meta.id; this.status = meta.httpStatusCode ?? (meta.kind === 'permission' ? 403 : 400);
	}
}
/** Hashed literal endpoint/gate/limiter methods, real repositories and Redis; identity-only UserLite double. */
export function createBubbleGameSource(manager: EntityManager, redis: Redis, options: { now(): number; newId(now: number): string; production?: boolean; enableIpRateLimit?: boolean }) {
	const directory = new URL('../fixtures/bubble-game/', import.meta.url);
	const manifest = JSON.parse(readFileSync(new URL('manifest.json', directory), 'utf8')) as { files: Record<string, { sha256: string }> };
	const read = (name: string) => {
		const bytes = readFileSync(new URL(`${name}.ts.txt`, directory));
		if (createHash('sha256').update(bytes).digest('hex') !== manifest.files[name].sha256) {
			throw Error(`Source hash mismatch: ${name}`);
		}
		return ts.createSourceFile(name, bytes.toString(), ts.ScriptTarget.Latest, true);
	};
	class Clock extends Date {
		constructor(value?: string | number) {
			super(value === undefined ? options.now() : value);
		}
		static now() {
			return options.now();
		}
	}
	const evaluate = (source: string, globals: object = {}): any => vm.runInNewContext(ts.transpile(source, { target: ts.ScriptTarget.ES2022 }), { Date: Clock, ApiError: SourceBubbleError, MoreThan, Limiter, IPCIDR, process: { env: { NODE_ENV: options.production ? 'production' : 'test' } }, ...globals });
	const method = (file: ts.SourceFile, name: string) => {
		const node = file.statements.find(ts.isClassDeclaration)!.members.find(member => member.name?.getText(file) === name) as ts.MethodDeclaration;
		// Bind the private diagnostics callback explicitly without replacing gate decisions.
		return evaluate(`(${node.modifiers?.some(mod => mod.kind === ts.SyntaxKind.AsyncKeyword) ? 'async ' : ''}function(${node.parameters.map(param => param.getText(file)).join(',')}) ${node.body!.getText(file).replaceAll('this.#onExecError', 'this.onExecError')})`, { getIpHash });
	};
	const ipFile = read('ip-hash');
	const ipFunction = ipFile.statements.find(ts.isFunctionDeclaration)!;
	const getIpHash = evaluate(`(function(${ipFunction.parameters.map(p => p.getText(ipFile)).join(',')}) ${ipFunction.body!.getText(ipFile)})`);
	const limiterFile = read('rate-limiter');
	const limiter: any = { disabled: !options.production, redisClient: redis, logger: { debug() {} } };
	limiter.checkLimiter = method(limiterFile, 'checkLimiter');
	limiter.limit = method(limiterFile, 'limit');
	const call = method(read('api-call'), 'call');
	const endpoints = Object.fromEntries(['register', 'ranking'].map(name => {
		const file = read(name);
		const declarations = file.statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : []);
		const get = (key: string) => declarations.find(node => node.name.getText(file) === key)!.initializer!.getText(file);
		const meta = evaluate(`(${get('meta')})`, { ms: (value: string) => ({ '1hour': 3600000, '30sec': 30000 })[value] });
		const params = evaluate(`(${get('paramDef')})`);
		const constructor = file.statements.find(ts.isClassDeclaration)!.members.find(ts.isConstructorDeclaration)!;
		const superCall = (constructor.body!.statements.find(node => ts.isExpressionStatement(node) && ts.isCallExpression(node.expression) && node.expression.expression.kind === ts.SyntaxKind.SuperKeyword) as ts.ExpressionStatement).expression as ts.CallExpression;
		const callback = superCall.arguments[2] as ts.ArrowFunction;
		const run = evaluate(`(async function(${callback.parameters.map(param => param.getText(file)).join(',')}) ${callback.body.getText(file)})`, { meta });
		const validate = new Ajv({ useDefaults: true }).compile(params);
		const service = { bubbleGameRecordsRepository: manager.getRepository(MiBubbleGameRecord), idService: { gen: options.newId }, userEntityService: { async packMany(users: { id: string }[]) {
			return users.map(user => ({ id: user.id }));
		} } };
		return [name, { name: `bubble-game/${name}`, meta, params, async exec(input: unknown, user: { id: string } | null) {
			if (!validate(input)) {
				throw new SourceBubbleError({ code: 'INVALID_PARAM', id: '3d81ceae-475f-4600-b2a8-2bc116157532', message: 'Invalid param.' });
			}
			return run.call(service, input, user);
		} }];
	}));
	return {
		endpoints,
		call(operation: 'register' | 'ranking', input: object, actor: { id: string; isSuspended?: boolean; movedToUri?: string } | null = null, permission?: string[], factor = 1, ip = '127.0.0.1') {
			return call.call({ config: { enableIpRateLimit: options.enableIpRateLimit }, logger: { warn() {} }, meta: { rootUserId: null }, roleService: { async getUserPolicies() {
				return { rateLimitFactor: factor };
			} }, rateLimiterService: limiter, onExecError(_endpoint: unknown, _input: unknown, error: unknown) {
				throw error;
			} }, endpoints[operation], actor, permission === undefined ? null : { permission }, structuredClone(input), null, { method: 'POST', ip, headers: {} });
		},
	};
}
