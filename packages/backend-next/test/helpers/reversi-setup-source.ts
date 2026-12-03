/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import vm from 'node:vm';
import ts from 'typescript';
import { LessThan } from 'typeorm';
import { Redis } from 'ioredis';
import { WebSocketServer } from 'ws';
import { Hono } from 'hono';
import * as Reversi from 'misskey-reversi';
import { MiUser, MiReversiGame } from 'backend-upstream/entities';
import { listenHttp, closeHttp } from '../../src/processes/http.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import type { DataSource } from 'typeorm';
import type { RuntimeConfig } from '../../src/config/types.js';

/** Literal hashed methods; UserLite packing, timers, socket envelope and DI are explicit doubles. */
export async function openReversiSetupSource(dataSource: DataSource, redis: Redis, config: RuntimeConfig) {
	const directory = new URL('../fixtures/reversi-setup/', import.meta.url);
	const manifest = JSON.parse(readFileSync(new URL('manifest.json', directory), 'utf8'));
	const source = (path: string, hash: string) => {
		const bytes = readFileSync(new URL(path, directory));
		if (createHash('sha256').update(bytes).digest('hex') !== hash) {
			throw Error(`Source hash mismatch: ${path}`);
		}
		return ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
	};
	const globals = { reversiUpdateKeys: ['map', 'bw', 'isLlotheo', 'canPutEverywhere', 'loopedBoard', 'timeLimitForEachTurn'], LessThan, Reversi, Date, Math, setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
		isJsonObject: (value: unknown) => typeof value === 'object' && value !== null && !Array.isArray(value),
		assertBw: (value: string) => ['random', '1', '2'].includes(value),
		awaitAll: async (value: object) => Object.fromEntries(await Promise.all(Object.entries(value).map(async ([key, item]) => [key, await item]))),
	};
	const method = (sf: ts.SourceFile, name: string): any => {
		const node = sf.statements.find(ts.isClassDeclaration)!.members.find(member => member.name?.getText(sf) === name) as ts.MethodDeclaration;
		const async = node.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) ? 'async ' : '';
		return vm.runInNewContext(ts.transpile(`(${async}function(${node.parameters.map(p => p.getText(sf)).join(',')}) ${node.body!.getText(sf)})`, { target: ts.ScriptTarget.ES2022 }), globals);
	};
	const pending = new Set<Promise<unknown>>();
	const failures: unknown[] = [];
	const track = (value: unknown): any => {
		if (value instanceof Promise || (value && typeof (value as any).then === 'function')) {
			const work = Promise.resolve(value); pending.add(work);
			void work.then(() => pending.delete(work), error => {
				pending.delete(work); failures.push(error);
			});
		}
		return value;
	};
	const idle = async () => {
		while (pending.size) {
			await Promise.allSettled([...pending]);
		}
		if (failures.length) {
			throw new AggregateError(failures.splice(0), 'source background work failed');
		}
	};
	const ids = createIdCodec(config.id);
	const games = dataSource.getRepository(MiReversiGame);
	const users = dataSource.getRepository(MiUser);
	const idService = { gen: ids.newId, parse: (id: string) => ({ date: new Date(ids.createdAtFromId(id)) }) };
	const packer = { packDetail: method(source(manifest.packerFixture, manifest.packerSha256), 'packDetail'),
		userEntityService: { async pack(user: MiUser) {
			return { id: user.id, username: user.username, name: user.name };
		} }, idService, reversiGamesRepository: games };
	const service: any = { redisClient: redis, reversiGamesRepository: games, idService, reversiGameEntityService: packer,
		globalEventService: { publishReversiGameStream(id: string, type: string, body: unknown) {
			track(redis.publish('reversi-setup-source.test', JSON.stringify({ channel: `reversiGameStream:${id}`, message: { type, body } })));
		} } };
	const sf = source(manifest.serviceFixture, manifest.serviceSha256);
	for (const name of ['get', 'getBakeProps', 'cacheGame', 'deleteGameCache', 'isValidReversiUpdateKey', 'isValidReversiUpdateValue', 'gameReady', 'updateSettings', 'cancelGame', 'startGame', 'endGame', 'cleanOutdatedGames', 'putStoneToGame', 'checkTimeout', 'surrender']) {
		const run = method(sf, name);
		service[name] = (...args: unknown[]) => track(run.apply(service, args));
	}
	const channel = source('channel.ts.txt', manifest.channel.sha256);
	const methods = Object.fromEntries(['init', 'dispose', 'onMessage', 'ready', 'updateSettings', 'cancelGame', 'putStone', 'claimTimeIsUp'].map(name => [name, method(channel, name)]));
	const endpoint = source('surrender.ts.txt', manifest.surrender.sha256);
	const variables = endpoint.statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : []);
	const evaluate = (text: string): any => vm.runInNewContext(ts.transpile(text, { target: ts.ScriptTarget.ES2022 }), {
		ApiError: class extends Error {
			constructor(meta: object) {
 super(); Object.assign(this, meta); 
}
		},
	});
	const meta = evaluate(`(${variables.find(node => node.name.getText(endpoint) === 'meta')!.initializer!.getText(endpoint)})`);
	const constructor = endpoint.statements.find(ts.isClassDeclaration)!.members.find(ts.isConstructorDeclaration)!;
	const call = (constructor.body!.statements[0] as ts.ExpressionStatement).expression as ts.CallExpression;
	const callback = call.arguments[2] as ts.ArrowFunction;
	const run = evaluate(`((meta) => async function(ps, me) ${callback.body.getText(endpoint)})`)(meta);
	const app = new Hono().post('/api/reversi/surrender', async context => {
		const me = await users.findOneByOrFail({ token: context.req.header('Authorization')!.slice(7) });
		try {
			await run.call({ reversiService: service }, await context.req.json(), me);
			return context.body(null, 204);
		} catch (error: any) {
			return context.json({ error: { code: error.code ?? 'INTERNAL_ERROR', id: error.id, message: error.message, kind: 'client' } }, error.code ? 400 : 500);
		}
	});
	const server = await listenHttp(app, { port: 0 });
	const subscriber = new Redis({ ...config.redisForPubsub, keyPrefix: '' });
	await subscriber.subscribe('reversi-setup-source.test');
	const events = new EventEmitter();
	subscriber.on('message', (_topic, text) => {
		const value = JSON.parse(text); events.emit(value.channel, value.message.type, value.message.body);
	});
	const wss = new WebSocketServer({ server });
	wss.on('connection', (ws, request) => {
		const channels = new Map<string, any>();
		let queue = Promise.resolve();
		ws.on('message', data => {
			queue = queue.then(async () => {
				const { type, body } = JSON.parse(data.toString());
				if (type === 'disconnect') {
					channels.get(body.id)?.dispose(); channels.delete(body.id); return;
				}
				if (type === 'ch' || type === 'channel') {
					channels.get(body.id)?.onMessage(body.type, body.body); return;
				}
				if (type !== 'connect' || body.channel !== 'reversiGame') {
					return;
				}
				channels.get(body.id)?.dispose();
				const token = new URL(request.url!, 'http://localhost').searchParams.get('i');
				const user = token ? await users.findOneByOrFail({ token }) : null;
				const instance: any = { user, gameId: null, subscriber: events, reversiService: service,
					send: (type: string, value: unknown) => ws.send(JSON.stringify({ type: 'channel', body: { id: body.id, type, body: value } })) };
				for (const [name, method] of Object.entries(methods)) {
					instance[name] = (...args: unknown[]) => track(method.apply(instance, args));
				}
				channels.set(body.id, instance); await instance.init(body.params ?? {});
				if (body.pong) {
					ws.send(JSON.stringify({ type: 'connected', body: { id: body.id } }));
				}
			}).catch(error => {
				failures.push(error);
			});
		});
		ws.on('close', () => {
			for (const instance of channels.values()) {
				instance.dispose();
			} channels.clear();
		});
	});
	return { server, service, idle, async close() {
		for (const client of wss.clients) {
			client.terminate();
		}
		await new Promise<void>(resolve => wss.close(() => resolve()));
		await closeHttp(server); await subscriber.quit(); await idle();
	} };
}
