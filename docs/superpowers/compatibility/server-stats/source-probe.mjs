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
const pin = '8e07cf085adf7009583d234a208e30436f020e26';
const root = new URL('../../../../', import.meta.url);
const hash = value => createHash('sha256').update(value).digest('hex');
const corpusBytes = readFileSync(new URL('./corpus.json', import.meta.url));
const corpus = JSON.parse(corpusBytes);
const sources = [];
function methods(path, names, context) {
	const bytes = execFileSync('git', ['show', `${pin}:${path}`], { cwd: root });
	if (!sources.some(source => source.path === path)) {
		sources.push({ path, gitBlob: execFileSync('git', ['rev-parse', `${pin}:${path}`], { cwd: root }).toString().trim(), sha256: hash(bytes) });
	}
	const source = ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
	const cls = source.statements.find(ts.isClassDeclaration);
	const selected = names.map(name => {
		const method = cls.members.find(member => member.name?.getText(source) === name);
		assert(method, name);
		return method.getText(source).replaceAll(/@bindThis\s*/g, '');
	});
	return vm.runInNewContext(ts.transpile(`(class { ${selected.join('\n')} }).prototype`, { target: ts.ScriptTarget.ES2022 }), context);
}
function summary(samples) {
	return { count: samples.length, first: samples[0] ?? null, last: samples.at(-1) ?? null, sha256: hash(JSON.stringify(samples)) };
}
const cases = [];
for (const input of corpus.cases) {
	const ev = new EventEmitter();
	let interval;
	let intervalMs;
	let metricIndex = 0;
	const metrics = input.metrics ?? corpus.metrics;
	const context = {
		ev, interval: 2000,
		roundCpu: num => Math.round(num * 1000) / 1000, round: num => Math.round(num * 10) / 10,
		cpuUsage: async () => metrics.cpu + metricIndex++, mem: async () => metrics.mem, net: async () => metrics.net, fs: async () => metrics.fs,
		setInterval: (callback, ms) => { interval = callback; intervalMs = ms; return 1; },
		clearInterval: () => { interval = undefined; },
		isJsonObject: value => value !== null && typeof value === 'object' && !Array.isArray(value),
	};
	const producer = Object.assign(Object.create(methods('packages/backend/src/daemons/ServerStatsService.ts', ['start', 'dispose'], context)), { meta: { enableServerMachineStats: input.enabled } });
	const channel = Object.create(methods('packages/backend/src/server/api/stream/channels/server-stats.ts', ['init', 'onStats', 'onMessage', 'dispose'], context));
	const messages = [];
	channel.send = (type, body) => messages.push({ type, body });
	channel.onStats = channel.onStats.bind(channel);
	await channel.init({});
	await producer.start();
	await new Promise(resolve => setImmediate(resolve));
	for (let i = 1; i < input.ticks; i++) {
		if (input.disconnectBeforeLast && i === input.ticks - 1) {
			channel.dispose();
		}
		await interval?.();
	}
	for (const body of input.requests) {
		channel.onMessage('requestLog', body);
	}
	const stats = messages.filter(message => message.type === 'stats').map(message => message.body);
	const logs = messages.filter(message => message.type === 'statsLog').map(message => summary(message.body));
	producer.dispose();
	channel.dispose();
	cases.push({ id: input.id, expected: { intervalMs: intervalMs ?? null, stats: summary(stats), logs, statsListenersAfterDispose: ev.listenerCount('serverStats') } });
}
const result = { upstreamCommit: pin, corpusSha256: hash(corpusBytes), layer: 'literal pinned producer/channel methods with explicit metric, event-bus and timer doubles', sources, cases };
writeFileSync(new URL('./observations.json', import.meta.url), `${JSON.stringify(result, null, 2)}\n`);
console.log(`server-stats source: ${cases.length} cases`);
