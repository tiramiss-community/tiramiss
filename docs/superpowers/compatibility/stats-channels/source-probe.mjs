/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(new URL('../../../../packages/backend-next/package.json', import.meta.url));
const ts = require('typescript');
const root = new URL('../../../../', import.meta.url);
const bytes = readFileSync(new URL('./corpus.json', import.meta.url));
const corpus = JSON.parse(bytes);
const hash = value => createHash('sha256').update(value).digest('hex');
const clone = value => JSON.parse(JSON.stringify(value));
const summary = values => ({ count: values.length, first: values[0] ?? null, last: values.at(-1) ?? null, sha256: hash(JSON.stringify(values)) });
const sources = [];
const bus = new EventEmitter();
const timers = new Map();
const events = [];
let index = 0;
const context = {
	ev: bus, isJsonObject: value => value !== null && typeof value === 'object' && !Array.isArray(value),
	setInterval: (callback, ms) => { const token = {}; timers.set(token, { callback, ms }); return token; },
	clearInterval: token => timers.delete(token),
	MAX_CHANNELS_PER_CONNECTION: 32, ContextIdFactory: { create: () => ({}) }, WebSocket: { WebSocket: { OPEN: 1 } },
	Bull: { QueueEvents: class extends EventEmitter { constructor() { super(); events.push(this); } } },
	QUEUE: { DELIVER: 'deliver', INBOX: 'inbox' }, baseQueueOptions: () => ({}),
	cpuUsage: async () => index, mem: async () => ({ total: 20, available: 5, active: 10 }),
	net: async () => ({ rx_sec: 3, tx_sec: 4 }), fs: async () => ({ rIO_sec: 5, wIO_sec: 6 }),
	roundCpu: num => Math.round(num * 1000) / 1000, round: num => Math.round(num * 10) / 10,
};
function load(path, members) {
	const sourceBytes = execFileSync('git', ['show', `${corpus.upstreamCommit}:${path}`], { cwd: root });
	const binding = { path, gitBlob: execFileSync('git', ['rev-parse', `${corpus.upstreamCommit}:${path}`], { cwd: root }).toString().trim(), sha256: hash(sourceBytes) };
	sources.push(binding);
	const source = ts.createSourceFile(path, sourceBytes.toString(), ts.ScriptTarget.Latest, true);
	const constants = {};
	if (path.includes('/daemons/')) {
		const declaration = source.statements.filter(ts.isVariableStatement).flatMap(statement => statement.declarationList.declarations).find(declaration => declaration.name.getText(source) === 'interval');
		assert(declaration?.initializer && ts.isNumericLiteral(declaration.initializer), `${path}: numeric interval declaration`);
		constants.interval = Number(declaration.initializer.text);
		assert(constants.interval > 0, `${path}: positive interval`);
		binding.intervalMs = constants.interval;
	}
	const cls = source.statements.find(ts.isClassDeclaration);
	const selected = members.map(name => {
		const member = cls.members.find(member => member.name?.getText(source) === name);
		assert(member, name);
		return member.getText(source).replaceAll(/@bindThis\s*/g, '');
	});
	return vm.runInNewContext(ts.transpile(`(class { ${selected.join('\n')} })`, { target: ts.ScriptTarget.ES2022 }), { ...context, ...constants });
}
const Connection = load('packages/backend/src/server/api/stream/Connection.ts', ['connectChannel', 'disconnectChannel', 'onChannelMessageRequested', 'dispose']);
const channelClasses = Object.fromEntries(['server', 'queue'].map(name => [`${name}Stats`, load(`packages/backend/src/server/api/stream/channels/${name}-stats.ts`, ['chName', 'shouldShare', 'requireCredential', 'init', 'onStats', 'onMessage', 'dispose'])]));
const Server = load('packages/backend/src/daemons/ServerStatsService.ts', ['start', 'dispose']);
const Queue = load('packages/backend/src/daemons/QueueStatsService.ts', ['start', 'dispose']);
function connect(actor) {
	const messages = [];
	let request;
	const connection = Object.assign(new Connection(), {
		channels: new Map(), subscribingNotes: new Map(), wsConnection: { readyState: 1 },
		user: actor === 'guest' ? null : { id: 'member' }, token: actor === 'read-account-app' ? { permission: ['read:account'] } : null,
		getChannelConstructor: name => channelClasses[name],
		sendMessageToWs: (type, body) => messages.push(clone({ type, body })),
		moduleRef: {
			registerRequestByContextId: value => { request = value; },
			create: async Constructor => {
				const channel = Object.assign(new Constructor(), { id: request.id });
				channel.onStats = channel.onStats.bind(channel);
				channel.send = (type, body) => connection.sendMessageToWs('channel', { id: channel.id, type, body });
				return channel;
			},
		},
	});
	return { connection, messages };
}
const server = Object.assign(new Server(), { meta: { enableServerMachineStats: true } });
const queue = Object.assign(new Queue(), { config: {}, queueService: { deliverQueue: { getJobCounts: async () => ({ active: index, waiting: 2, delayed: 3 }) }, inboxQueue: { getJobCounts: async () => ({ active: index, waiting: 2, delayed: 3 }) } } });
const connected = connect('guest');
for (const name of Object.keys(channelClasses)) {
	await connected.connection.connectChannel(name, {}, name, true);
}
await server.start();
queue.start();
await new Promise(resolve => setImmediate(resolve));
const intervals = [...timers.values()].map(timer => timer.ms);
assert.deepEqual(intervals, sources.filter(source => source.intervalMs).map(source => source.intervalMs));
const step = Math.min(...intervals);
for (let elapsed = step; elapsed <= (corpus.sampleCount - 1) * Math.max(...intervals); elapsed += step) {
	index = elapsed / step;
	for (const timer of timers.values()) {
		if (elapsed % timer.ms === 0) {
			await timer.callback();
		}
	}
}
const producer = {};
for (const name of Object.keys(channelClasses)) {
	const stats = connected.messages.filter(message => message.body?.id === name && message.body.type === 'stats');
	const requests = corpus.requests.map(body => {
		const start = connected.messages.length;
		connected.connection.onChannelMessageRequested({ id: name, type: 'requestLog', body });
		return connected.messages.slice(start).map(message => ({ type: message.body.type, history: summary(message.body.body) }));
	});
	const beforeUnknown = connected.messages.length;
	connected.connection.onChannelMessageRequested({ id: name, type: 'unknown', body: { id: 'unknown', length: 1 } });
	producer[name] = { samples: summary(stats.map(message => message.body.body)), requests, unknownMessages: connected.messages.length - beforeUnknown };
}
connected.connection.dispose();
server.dispose(); queue.dispose();
assert.equal(timers.size, 0);
const lifecycle = [];
for (const actor of corpus.actors) {
	const { connection, messages } = connect(actor);
	await connection.connectChannel('s', {}, 'serverStats', true);
	await connection.connectChannel('q', {}, 'queueStats', true);
	await connection.connectChannel('ignored-s', {}, 'serverStats', true);
	await connection.connectChannel('ignored-q', {}, 'queueStats', true);
	bus.emit('serverStats', { marker: 'both-server' }); bus.emit('queueStats', { marker: 'both-queue' });
	// Replacing q with a shared serverStats first removes q, then ignores the duplicate.
	await connection.connectChannel('q', {}, 'serverStats', true);
	bus.emit('serverStats', { marker: 'replaced-server' }); bus.emit('queueStats', { marker: 'replaced-queue' });
	connection.disconnectChannel('s');
	await connection.connectChannel('q', {}, 'queueStats', true);
	bus.emit('queueStats', { marker: 'reconnected-queue' });
	connection.dispose();
	bus.emit('serverStats', { marker: 'late-server' }); bus.emit('queueStats', { marker: 'late-queue' });
	lifecycle.push({ actor, messages, listenersAfterDispose: { serverStats: bus.listenerCount('serverStats'), queueStats: bus.listenerCount('queueStats') } });
}
const result = { upstreamCommit: corpus.upstreamCommit, corpusSha256: hash(bytes), layer: 'literal pinned Connection, channel fields/methods and producer methods; explicit DI, metrics, QueueEvents, timer and event bus doubles; no upstream socket/PG/Redis', sources, intervals, producer, lifecycle };
const output = `${JSON.stringify(result, null, 2)}\n`;
if (process.argv.includes('--check')) {
	assert.equal(readFileSync(new URL('./observations.json', import.meta.url), 'utf8'), output);
} else {
	writeFileSync(new URL('./observations.json', import.meta.url), output);
}
console.log(`stats-channels source: 2 producers, ${corpus.requests.length * 2} history requests, ${lifecycle.length} connection lifecycles`);
