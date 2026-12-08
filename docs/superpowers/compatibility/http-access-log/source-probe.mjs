/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';

const root = new URL('../../../../', import.meta.url);
const require = createRequire(new URL('packages/backend-next/package.json', root));
const ts = require('typescript');
const upstreamCommit = '8e07cf085adf7009583d234a208e30436f020e26';
const time = '2026-12-08T00:00:00.000Z';
const processInfo = { processId: 579, isPrimary: false, workerId: 2 };
const env = { NODE_ENV: 'development' };
const envOption = { quiet: false, verbose: false };
const context = vm.createContext({
	Buffer,
	URLSearchParams,
	Date: class extends Date {
		constructor(value = time) { super(value); }
	},
	process: { pid: processInfo.processId, env },
	cluster: { isPrimary: processInfo.isPrimary, worker: { id: processInfo.workerId } },
	envOption,
});
const sha256 = value => createHash('sha256').update(value).digest('hex');
const inputSHA256 = {};

function gitBlob(path) {
	const directory = mkdtempSync(join(tmpdir(), 'http-access-log-probe-'));
	try {
		const file = join(directory, 'blob');
		const descriptor = openSync(file, 'w');
		try {
			execFileSync('git', ['show', `${upstreamCommit}:${path}`], { cwd: root, stdio: ['ignore', descriptor, 'inherit'] });
		} finally {
			closeSync(descriptor);
		}
		return readFileSync(file);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}

function load(path) {
	const input = gitBlob(path);
	inputSHA256[path] = sha256(input);
	const file = ts.createSourceFile(path, input.toString(), ts.ScriptTarget.Latest, true);
	const source = file.statements.filter(node => !ts.isImportDeclaration(node)).map(node => node.getFullText(file)).join('');
	const javascript = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
	const exported = {};
	vm.runInContext(`(function(exports) {${javascript}\n})`, context, { filename: path })(exported);
	Object.assign(context, exported);
	return exported;
}

load('packages/backend/src/logging/LogNormalizer.ts');
const { LogManager } = load('packages/backend/src/logging/LogManager.ts');
const { JsonConsoleBackend } = load('packages/backend/src/logging/JsonConsoleBackend.ts');
const { registerHttpAccessLog } = load('packages/backend/src/server/http-access-log.ts');

const configuration = [
	{ id: 'omitted' },
	{ id: 'null-access', input: null },
	{ id: 'defaults', input: {} },
	{ id: 'explicit-empty', input: { statusClasses: [] } },
	{ id: 'status-classes', input: { statusClasses: ['4xx', '2xx', '4xx', '5xx', '3xx'] } },
	{ id: 'minimum', input: { bodies: { request: true, maxBytes: 1 } } },
	{ id: 'maximum', input: { bodies: { response: true, maxBytes: 131072 } } },
	{ id: 'above-maximum', input: { bodies: { maxBytes: 131073 } } },
	{ id: 'zero', input: { bodies: { maxBytes: 0 } } },
	{ id: 'fraction', input: { bodies: { maxBytes: 1.5 } } },
	{ id: 'string-size', input: { bodies: { maxBytes: '16384' } } },
	{ id: 'bad-access', input: true },
	{ id: 'bad-classes', input: { statusClasses: '2xx' } },
	{ id: 'bad-class', input: { statusClasses: ['2xx', '1xx'] } },
	{ id: 'bad-bodies', input: { bodies: null } },
	{ id: 'bad-request', input: { bodies: { request: 'true' } } },
	{ id: 'bad-response', input: { bodies: { response: 1 } } },
	{ id: 'production', nodeEnv: 'production', input: { statusClasses: ['4xx'], bodies: { request: true, response: true } } },
].map(item => {
	env.NODE_ENV = item.nodeEnv ?? 'development';
	const manager = new LogManager(new JsonConsoleBackend());
	try {
		const warnings = manager.configure({ access: item.input });
		return { ...item, resolved: manager.getAccessLogConfiguration(), enabled: manager.isAccessLogEnabled(), warnings };
	} catch (error) {
		return { ...item, error: error.message };
	}
});
env.NODE_ENV = 'development';

const responseCases = [
	{ id: 'ok', status: 200, method: 'GET', route: '/items/:id', length: '2', payload: 'ok' },
	{ id: 'redirect', status: 302, method: 'GET', route: '/redirect', length: 0 },
	{ id: 'not-found', status: 404, method: 'GET' },
	{ id: 'error', status: 500, method: 'GET', route: '/failure', length: '6', errorType: 'AccessTestError', payload: 'failed' },
	{ id: 'stream', status: 200, method: 'GET', route: '/stream', stream: true, bodies: { response: true } },
	{ id: 'selected-out', status: 200, method: 'GET', route: '/items/:id', statusClasses: ['4xx'] },
	{ id: 'disabled', status: 200, method: 'GET', route: '/items/:id', statusClasses: [] },
	{ id: 'quiet', status: 200, method: 'GET', route: '/items/:id', quiet: true },
].map(item => {
	envOption.quiet = Boolean(item.quiet);
	const lines = [];
	const manager = new LogManager(new JsonConsoleBackend({ output: line => lines.push(JSON.parse(line)) }));
	manager.configure({
		level: 'off',
		domains: { http: 'off' },
		access: { statusClasses: item.statusClasses ?? ['2xx', '3xx', '4xx', '5xx'], bodies: item.bodies },
	});

	const hooks = new Map();
	registerHttpAccessLog({ addHook(name, handler) { hooks.set(name, handler); } }, manager);
	const request = { method: item.method, routeOptions: { url: item.route }, headers: {} };
	const reply = {
		statusCode: item.status,
		elapsedTime: 12.5,
		getHeader(name) { return name === 'content-length' ? item.length : 'text/plain'; },
	};
	const payload = item.stream ? { getReader() { throw new Error('stream must stay untouched'); } } : item.payload;
	hooks.get('onRequest')?.(request, reply, assert.ifError);
	if (item.errorType) {
		hooks.get('onError')(request, reply, { name: item.errorType, message: 'private', stack: 'private' }, assert.ifError);
	}
	hooks.get('onSend')?.(request, reply, payload, (error, sent) => {
		assert.ifError(error);
		assert.strictEqual(sent, payload);
	});
	assert.deepEqual(lines, []);
	hooks.get('onResponse')?.(request, reply, assert.ifError);
	return { id: item.id, hooks: [...hooks.keys()], records: lines };
});

const output = JSON.stringify({
	upstreamCommit,
	inputSHA256,
	probeSHA256: sha256(readFileSync(new URL(import.meta.url))),
	observationKind: 'Literal source methods with fixed clock, process and environment, mocked Fastify hooks and injected JSON sink',
	configuration,
	responseCases,
}, null, 2) + '\n';
const target = new URL('./observations.json', import.meta.url);
if (process.argv[2] === '--write') {
	writeFileSync(target, output);
} else {
	assert.equal(process.argv[2], '--check');
	assert.equal(readFileSync(target, 'utf8'), output);
}
console.log(`HTTP access log fixed source ${configuration.length} configuration and ${responseCases.length} hook cases ${process.argv[2]} PASS`);
