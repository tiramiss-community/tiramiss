/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import vm from 'node:vm';
import ts from 'typescript';
import { Ajv } from 'ajv';
import { MoreThan, In } from 'typeorm';
import { Redis } from 'ioredis';
import { WebSocketServer } from 'ws';
import { Hono } from 'hono';
import { MiUser, MiReversiGame } from 'backend-upstream/entities';
import { listenHttp, closeHttp } from '../../src/processes/http.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import type { DataSource } from 'typeorm';
import type { RuntimeConfig } from '../../src/config/types.js';

const directory = new URL('../fixtures/reversi-matchmaking/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.json', directory), 'utf8'));

function source(name: string) {
	const bytes = readFileSync(new URL(`${name}.ts.txt`, directory));
	if (createHash('sha256').update(bytes).digest('hex') !== manifest.files[name].sha256) {
		throw Error(`Source hash mismatch: ${name}`);
	}
	return ts.createSourceFile(name, bytes.toString(), ts.ScriptTarget.Latest, true);
}

/** Literal pinned methods; Repository.insertOne and UserLite identity are explicit doubles. */
export async function openReversiSource(dataSource: DataSource, redis: Redis, config: RuntimeConfig) {
	const ids = createIdCodec(config.id);
	const pending = new Set<Promise<unknown>>();
	const failures: unknown[] = [];
	const track = (promise: Promise<unknown>) => {
		pending.add(promise);
		void promise.then(() => pending.delete(promise), error => {
			pending.delete(promise);
			failures.push(error);
		});
	};

	async function idle() {
		await Promise.allSettled([...pending]);
		if (failures.length) {
			throw new AggregateError(failures.splice(0), 'source background work failed');
		}
	}

	const globals = {
		MoreThan, INVITATION_TIMEOUT_MS: 20000, Reversi: { maps: { eighteight: { data: ['--------', '--------', '--------', '---wb---', '---bw---', '--------', '--------', '--------'] } } },
		assertBw: (bw: string) => ['random', '1', '2'].includes(bw), Math, Date,
		awaitAll: async (object: object) => Object.fromEntries(await Promise.all(Object.entries(object).map(async ([key, value]) => [key, await value]))),
		ApiError: class extends Error {
			code: string;
			id: string;
			constructor(meta: { message: string; code: string; id: string }) {
				super(meta.message); this.code = meta.code; this.id = meta.id;
			}
		},
	};
	const evaluate = (text: string): any => vm.runInNewContext(ts.transpile(text, { target: ts.ScriptTarget.ES2022 }), globals);
	const method = (sf: ts.SourceFile, name: string) => {
		const node = sf.statements.find(ts.isClassDeclaration)!.members.find(member => member.name?.getText(sf) === name) as ts.MethodDeclaration;
		return evaluate(`(function(${node.parameters.map(p => p.getText(sf)).join(',')}) ${node.body!.getText(sf)})`.replace('(function(', '(async function('));
	};
	const users = dataSource.getRepository(MiUser);
	const games = dataSource.getRepository(MiReversiGame);
	const packUser = async (value: string | MiUser) => {
		const user = typeof value === 'string' ? await users.findOneByOrFail({ id: value }) : value;
		return { id: user.id, username: user.username, name: user.name };
	};
	const userEntityService = { pack: packUser, packMany: async (values: string[]) => Promise.all((await users.findBy({ id: In(values) })).map(packUser)) };
	const idService = { gen: ids.newId, parse: (id: string) => ({ date: new Date(ids.createdAtFromId(id)) }) };
	const repository = Object.assign(Object.create(games), {
		async insertOne(value: object, options: object) {
			await games.insert(value);
			return games.findOneOrFail({ where: { id: (value as MiReversiGame).id }, ...options });
		},
	});
	const packer = { packDetail: method(source('packer'), 'packDetail'), userEntityService, idService, reversiGamesRepository: repository };
	const service: any = {
		redisClient: redis, reversiGamesRepository: repository, idService, userEntityService, reversiGameEntityService: packer,
		globalEventService: {
			publishReversiStream(userId: string, type: string, body: unknown) {
				track(redis.publish('reversi-source.test', JSON.stringify({ channel: `reversiStream:${userId}`, message: { type, body } })));
			}
		},
	};
	const sf = source('service');
	for (const name of ['matchSpecificUser', 'matchAnyUser', 'matchSpecificUserCancel', 'matchAnyUserCancel', 'matched', 'getInvitations', 'cacheGame']) {
		service[name] = method(sf, name);
	}
	const cacheGame = service.cacheGame.bind(service);
	service.cacheGame = (game: MiReversiGame) => {
		const work = cacheGame(game); track(work); return work;
	};
	const app = new Hono();
	for (const name of ['match', 'cancel-match', 'invitations']) {
		const endpoint = source(name);
		const variables = endpoint.statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : []);
		const meta = evaluate(`(${variables.find(node => node.name.getText(endpoint) === 'meta')!.initializer!.getText(endpoint)})`);
		const schema = evaluate(`(${variables.find(node => node.name.getText(endpoint) === 'paramDef')!.initializer!.getText(endpoint)})`);
		const constructor = endpoint.statements.find(ts.isClassDeclaration)!.members.find(ts.isConstructorDeclaration)!;
		const call = (constructor.body!.statements.find(node => ts.isExpressionStatement(node) && ts.isCallExpression(node.expression) && node.expression.expression.kind === ts.SyntaxKind.SuperKeyword) as ts.ExpressionStatement).expression as ts.CallExpression;
		const callback = call.arguments[2] as ts.ArrowFunction;
		const run = evaluate(`((meta) => async function(${callback.parameters.map(p => p.getText(endpoint)).join(',')}) ${callback.body.getText(endpoint)})`)(meta);
		const ajv = new Ajv({ useDefaults: true }); ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/); const validate = ajv.compile(schema);
		app.post(`/api/reversi/${name}`, async context => {
			const input = await context.req.json();
			const me = await users.findOneByOrFail({ token: context.req.header('Authorization')!.slice(7) });
			if (!validate(input)) {
				return context.json({ error: { code: 'INVALID_PARAM' } }, 400);
			}
			try {
				const result = await run.call({
					reversiService: service, reversiGameEntityService: packer, userEntityService,
					getterService: {
						async getUser(id: string) {
							const user = await users.findOneBy({ id });
							if (!user) {
								throw Object.assign(new Error('No such user.'), { id: '15348ddd-432d-49c2-8a5a-8069753becff' });
							}
							return user;
						}
					},
				}, input, me);
				return result == null ? context.body(null, 204) : context.json(result);
			} catch (error: any) {
				return context.json({ error: { code: error.code ?? 'INTERNAL_ERROR', id: error.id, message: error.message } }, error.code ? 400 : 500);
			}
		});
	}
	const server = await listenHttp(app, { port: 0 });
	const subscriber = new Redis({ ...config.redisForPubsub, keyPrefix: '' });
	await subscriber.subscribe('reversi-source.test');
	const events = new EventEmitter();
	subscriber.on('message', (_topic, text) => {
		const value = JSON.parse(text); events.emit(value.channel, value.message.type, value.message.body);
	});
	const channel = source('channel');
	const init = method(channel, 'init'); const dispose = method(channel, 'dispose');
	const wss = new WebSocketServer({ server });
	wss.on('connection', (ws, request) => {
		let instance: any;
		ws.on('message', async data => {
			const { type, body } = JSON.parse(data.toString());
			if (type === 'disconnect') {
				await dispose.call(instance); return;
			}
			if (type !== 'connect' || body.channel !== 'reversi') {
				return;
			}
			const token = new URL(request.url!, 'http://localhost').searchParams.get('i');
			const user = await users.findOneByOrFail({ token: token! });
			instance = { user, subscriber: events, send: (type: string, value: unknown) => ws.send(JSON.stringify({ type: 'channel', body: { id: body.id, type, body: value } })) };
			await init.call(instance, {});
			ws.send(JSON.stringify({ type: 'connected', body: { id: body.id } }));
		});
		ws.on('close', () => {
			if (instance) {
				void dispose.call(instance);
			}
		});
	});
	return {
		server,
		idle,
		async close() {
			for (const client of wss.clients) {
				client.terminate();
			}
			await new Promise<void>(resolve => wss.close(() => resolve()));
			await closeHttp(server); await subscriber.quit(); await idle();
		},
	};
}
