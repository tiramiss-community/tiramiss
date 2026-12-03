/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
const require = createRequire(new URL('../../../../packages/backend-next/package.json', import.meta.url));
const ts = require('typescript');
const Parser = require('rss-parser');
const pin = '8e07cf085adf7009583d234a208e30436f020e26';
const manifest = [];
class ApiError extends Error {
	constructor(meta) { super(meta.message); Object.assign(this, { code: meta.code, id: meta.id, status: meta.httpStatusCode ?? 400 }); }
}
function load(name) {
	const path = `packages/backend/src/server/api/endpoints/${name}.ts`;
	const bytes = execFileSync('git', ['show', `${pin}:${path}`], { cwd: new URL('../../../../', import.meta.url) });
	manifest.push({ path, sha256: createHash('sha256').update(bytes).digest('hex') });
	const sf = ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
	const globals = { ApiError, Parser, createHash, ms: () => 3600000, MAX_URL_LENGTH: 8192, MAX_RESPONSE_SIZE: 1048576, MAX_CONCURRENT_REQUESTS: 32, URL };
	const evaluate = text => vm.runInNewContext(ts.transpile(text, { target: ts.ScriptTarget.ES2022 }), globals);
	const variables = sf.statements.flatMap(n => ts.isVariableStatement(n) ? [...n.declarationList.declarations] : []);
	for (const variable of variables.filter(n => n.name.getText(sf).startsWith('MAX_'))) globals[variable.name.getText(sf)] = evaluate(variable.initializer.getText(sf));
	const meta = evaluate(`(${variables.find(n => n.name.getText(sf) === 'meta').initializer.getText(sf)})`);
	globals.meta = meta;
	const cls = sf.statements.find(ts.isClassDeclaration);
	const ctor = cls.members.find(ts.isConstructorDeclaration);
	const callback = ctor.body.statements.find(n => ts.isExpressionStatement(n) && ts.isCallExpression(n.expression) && n.expression.expression.kind === ts.SyntaxKind.SuperKeyword).expression.arguments[2];
	const exec = evaluate(`(async function(${callback.parameters.map(p => p.getText(sf)).join(',')}) ${callback.body.getText(sf)})`);
	const self = { inFlightRequests: new Map(), activeRequestCount: 0 };
	for (const method of cls.members.filter(ts.isMethodDeclaration)) self[method.name.getText(sf)] = evaluate(`(function(${method.parameters.map(p => p.getText(sf)).join(',')}) ${method.body.getText(sf)})`.replace('(function(', method.modifiers?.some(n => n.kind === ts.SyntaxKind.AsyncKeyword) ? '(async function(' : '(function('));
	return { meta, self, exec: input => exec.call(self, input) };
}
const resource = load('fetch-external-resources');
const rss = load('fetch-rss');
const corpusBytes = readFileSync(new URL('./corpus.json', import.meta.url));
const corpus = JSON.parse(corpusBytes);
const results = [];
const capture = async run => {
	try { return { result: JSON.parse(JSON.stringify(await run())) }; } catch (error) {
		assert.notEqual(error.name, 'ReferenceError');
		return { error: error.code ?? 'INTERNAL_ERROR' };
	}
};
for (const item of corpus.resources) {
	resource.self.httpRequestService = { getJson: async () => { if (item.networkFailure) throw Error('network'); return item.json; } };
	results.push({ id: item.id, ...await capture(() => resource.exec({ url: 'https://example.test/data', hash: createHash('sha512').update(item.hashText).digest('hex') })) });
}
const requests = [];
rss.self.httpRequestService = { send: async (url, options) => { requests.push({ url, ...options }); return { url, text: async () => corpus.rss }; } };
for (const item of corpus.urls) results.push({ id: item.id, ...await capture(() => rss.exec({ url: item.url })) });
const shared = await Promise.all([rss.exec({ url: 'https://EXAMPLE.test:443/feed#one' }), rss.exec({ url: 'https://example.test/feed#two' })]);
assert.deepEqual(shared[0], shared[1]);
let release;
const held = new Promise(resolve => { release = resolve; });
let started = 0;
rss.self.httpRequestService.send = async url => { started++; await held; return { url, text: async () => corpus.rss }; };
const running = Array.from({ length: 32 }, (_, i) => rss.exec({ url: `https://example.test/${i}` }));
const duplicate = rss.exec({ url: 'https://example.test/0#dup' });
const overLimit = await capture(() => rss.exec({ url: 'https://example.test/33' }));
release(); await Promise.all([...running, duplicate]);
for (const failure of ['network', 'body', 'parse', 'final-url']) {
	rss.self.httpRequestService.send = async url => {
		if (failure === 'network') throw Error('network');
		return { url: failure === 'final-url' ? 'file:///tmp/feed' : url, text: async () => { if (failure === 'body') throw Error('body'); return failure === 'parse' ? 'invalid xml' : corpus.rss; } };
	};
	const failed = await capture(() => rss.exec({ url: 'https://example.test/feed' }));
	rss.self.httpRequestService.send = async url => ({ url, text: async () => corpus.rss });
	const recovered = await capture(() => rss.exec({ url: 'https://example.test/feed' }));
	results.push({ id: `recover-${failure}`, failed, recovered, active: rss.self.activeRequestCount, pending: rss.self.inFlightRequests.size });
}
// Run only the source gate branches that return before endpoint execution.
const gatePath = 'packages/backend/src/server/api/ApiCallService.ts';
const gateBytes = execFileSync('git', ['show', `${pin}:${gatePath}`], { cwd: new URL('../../../../', import.meta.url) });
manifest.push({ path: gatePath, sha256: createHash('sha256').update(gateBytes).digest('hex') });
const gateFile = ts.createSourceFile(gatePath, gateBytes.toString(), ts.ScriptTarget.Latest, true);
const accessDenied = gateFile.statements.flatMap(n => ts.isVariableStatement(n) ? [...n.declarationList.declarations] : []).find(n => n.name.getText(gateFile) === 'accessDenied');
const gateGlobals = { ApiError, process };
gateGlobals.accessDenied = vm.runInNewContext(ts.transpile(`(${accessDenied.initializer.getText(gateFile)})`, { target: ts.ScriptTarget.ES2022 }), gateGlobals);
const gateMethod = gateFile.statements.find(ts.isClassDeclaration).members.find(n => n.name?.getText(gateFile) === 'call');
const gate = vm.runInNewContext(ts.transpile(`(class { async call(${gateMethod.parameters.map(p => p.getText(gateFile)).join(',')}) ${gateMethod.body.getText(gateFile)} #onExecError() { throw new Error('Unexpected endpoint execution'); } }).prototype.call`, { target: ts.ScriptTarget.ES2022 }), gateGlobals);
const accessOrder = [];
for (const item of [
	{ id: 'guest-secure', guest: true, exhausted: true },
	{ id: 'app-secure', app: true, exhausted: true },
	{ id: 'native-suspended-exhausted', exhausted: true },
	{ id: 'native-suspended-available', exhausted: false },
]) {
	let policyReads = 0, quotaCharges = 0;
	const self = { roleService: { async getUserPolicies() { policyReads++; return { rateLimitFactor: 2 }; } }, rateLimiterService: { async limit() { quotaCharges++; return item.exhausted ? { info: { resetMs: 1000 } } : null; } } };
	const outcome = await capture(() => gate.call(self, { name: 'fetch-external-resources', meta: resource.meta }, item.guest ? null : { id: 'user', isSuspended: true }, item.app ? {} : null, {}, null, {}));
	accessOrder.push({ id: item.id, ...outcome, policyReads, quotaCharges });
}
const output = JSON.stringify({ upstreamCommit: pin, manifest, corpusSha256: createHash('sha256').update(corpusBytes).digest('hex'), access: { resource: { requireCredential: resource.meta.requireCredential, secure: resource.meta.secure, limit: resource.meta.limit }, rss: { requireCredential: rss.meta.requireCredential, allowGet: rss.meta.allowGet, cacheSec: rss.meta.cacheSec, limit: rss.meta.limit } }, results, accessOrder, sharing: { requests, started, overLimit, active: rss.self.activeRequestCount, pending: rss.self.inFlightRequests.size } }, null, 2) + '\n';
const target = new URL('./observations.json', import.meta.url);
if (process.argv[2] === '--write') writeFileSync(target, output);
else { assert.equal(process.argv[2], '--check'); assert.equal(readFileSync(target, 'utf8'), output); }
console.log(`external resources fixed source: ${results.length} outcomes, sharing/concurrency/recovery PASS`);
