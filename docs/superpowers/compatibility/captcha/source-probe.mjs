/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import vm from 'node:vm';

const mode = process.argv[2];
assert(['--write', '--check'].includes(mode), 'usage: source-probe.mjs --write|--check');
const upstream = process.env.BACKEND_NEXT_UPSTREAM_PATH;
const dependencies = process.env.CAPTCHA_PROBE_DEPENDENCIES;
assert(upstream, 'BACKEND_NEXT_UPSTREAM_PATH must name a checkout containing the pinned Git objects');
assert(dependencies, 'CAPTCHA_PROBE_DEPENDENCIES must name an isolated npm dependency directory');
const require = createRequire(resolve(dependencies, 'package.json'));
const ts = require('typescript');
const bcrypt = require('bcryptjs');
const fastify = require('fastify');
const dependencyVersions = Object.fromEntries(['typescript', 'bcryptjs', 'fastify'].map(name => [
	name, JSON.parse(readFileSync(resolve(dependencies, 'node_modules', name, 'package.json'))).version,
]));
assert.deepEqual(dependencyVersions, { typescript: '6.0.2', bcryptjs: '3.0.3', fastify: '5.12.5' });

const pin = '8e07cf085adf7009583d234a208e30436f020e26';
const corpusBytes = readFileSync(new URL('corpus.json', import.meta.url));
const corpus = JSON.parse(corpusBytes);
assert.equal(corpus.upstreamRevision, pin);
const sha = value => createHash('sha256').update(value).digest('hex');
const sources = [];
function readSource(relativePath) {
	const path = `packages/backend/src/${relativePath}`;
	const bytes = execFileSync('git', ['show', `${pin}:${path}`], { cwd: upstream });
	sources.push({ path, sha256: sha(bytes) });
	return ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
}
function bodyWithoutImports(source) {
	return source.statements.filter(node => !ts.isImportDeclaration(node)).map(node => node.getText(source)).join('\n');
}
const declarations = [
	'decorators.ts', 'misc/fastify-reply-error.ts', 'core/CaptchaService.ts',
	'server/api/SigninApiService.ts', 'server/api/SignupApiService.ts',
].map(path => bodyWithoutImports(readSource(path)));

const apiSource = readSource('server/api/ApiServerService.ts');
const apiServer = apiSource.statements.find(node => ts.isClassDeclaration(node) && node.name.text === 'ApiServerService');
const createApiServer = apiServer.members.find(node => ts.isMethodDeclaration(node) && node.name.getText(apiSource) === 'createServer');
const captchaRoutes = ['/signin-flow', '/signup'].map(path => {
	const route = createApiServer.body.statements.find(node => ts.isExpressionStatement(node)
		&& ts.isCallExpression(node.expression) && node.expression.expression.getText(apiSource) === 'fastify.post'
		&& node.expression.arguments[0]?.text === path);
	assert(route, `pinned route missing: ${path}`);
	return route.getText(apiSource);
});
declarations.push(`export function registerRoutes(fastify) { ${captchaRoutes.join('\n')} }`);

const environment = { NODE_ENV: 'production' };
const exports = {};
const decorator = () => () => {};
vm.runInNewContext(ts.transpileModule(declarations.join('\n'), {
	compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, experimentalDecorators: true },
}).outputText, {
	exports, Error, URL, URLSearchParams, bcrypt, process: { env: environment },
	Inject: decorator, Injectable: decorator, DI: {}, IsNull: () => null,
});

const { CaptchaError, CaptchaService, FastifyReplyError, SigninApiService, SignupApiService, registerRoutes } = exports;
const providerByPath = new Map([
	['/siteverify', 'hcaptcha'],
	['/api/v1/pow/siteverify', 'mcaptcha'],
	['/recaptcha/api/siteverify', 'recaptcha'],
	['/turnstile/v0/siteverify', 'turnstile'],
]);
let item;
let events;
const server = createServer(async (request, response) => {
	const chunks = [];
	for await (const chunk of request) chunks.push(chunk);
	const provider = providerByPath.get(request.url);
	events.push({ provider, method: request.method, contentType: request.headers['content-type'], body: Buffer.concat(chunks).toString() });
	if (!provider) {
		response.writeHead(404).end();
		return;
	}
	const scenario = item.replies?.[provider] ?? 'ok';
	const reply = corpus.providerReplies[scenario];
	if (reply.disconnect) {
		request.socket.destroy();
		return;
	}
	response.writeHead(reply.status, { 'content-type': 'application/json' });
	response.end(reply.raw ?? JSON.stringify(provider === 'mcaptcha' ? reply.mcaptcha : reply.other));
});
await new Promise((ready, reject) => {
	server.once('error', reject);
	server.listen(0, '127.0.0.1', ready);
});
const origin = `http://127.0.0.1:${server.address().port}`;
const http = { send: async (url, options, policy) => {
	events.push({ url, throwErrorWhenResponseNotOk: policy.throwErrorWhenResponseNotOk });
	const destination = new URL(url);
	return fetch(`${origin}${destination.pathname}${destination.search}`, {
		...options, redirect: 'manual', signal: AbortSignal.timeout(2000),
	});
} };

function describeError(error) {
	if (error instanceof FastifyReplyError) return { statusCode: error.statusCode, cause: describeError(error.message) };
	if (error instanceof CaptchaError) return { name: error.name, code: error.code.description, message: error.message };
	if (['SyntaxError', 'TypeError'].includes(error.name)) return { name: error.name };
	throw error;
}

const account = { id: 'fixture-user' };
const config = { url: 'https://misskey.example', enableIpRateLimit: false };
// A fixed synthetic password profile. Comparisons are performed by upstream's bcryptjs.
const password = await bcrypt.hash('fixture-password', '$2b$04$abcdefghijklmnopqrstuu');
const logger = { getLogger: () => ({ info: () => {} }) };

async function runApi(captcha, meta) {
	const signinsRepository = { insert: async row => { events.push({ history: { userId: row.userId, success: row.success } }); } };
	const profile = { password, twoFactorEnabled: item.twoFactorEnabled ?? false };
	const signin = new SigninApiService(config, meta, { findOneBy: async () => account },
		{ findOneByOrFail: async () => profile }, { countBy: async () => 0 }, signinsRepository,
		logger, { gen: () => 'fixture-history' }, null, { signin: () => {
			events.push({ call: 'signin' });
			return { finished: true };
		} }, null, null, captcha);
	const signup = new SignupApiService(config, meta, null, null, null, null, null, { pack: async () => account },
		null, captcha, { signup: async ({ host }) => {
			events.push({ call: 'signup', host });
			return { account, secret: 'fixture-token' };
		} }, null, null);
	const app = fastify();
	try {
		app.register((scope, _options, done) => {
			registerRoutes.call({ signinApiService: signin, signupApiService: signup }, scope);
			done();
		}, { prefix: '/api' });
		app.addHook('onError', async (_request, _reply, error) => {
			if (error instanceof FastifyReplyError) events.push({ error: describeError(error) });
		});
		const body = { ...corpus.requestBodies[item.body], ...item.fields };
		const reply = await app.inject({ method: 'POST', url: `/api/${item.operation}`, payload: body });
		assert(reply.statusCode < 500, `${item.id}: unexpected ${reply.statusCode} ${reply.body}`);
		return { status: reply.statusCode, body: reply.body ? reply.json() : null };
	} finally {
		await app.close();
	}
}

async function runCase() {
	environment.NODE_ENV = item.nodeEnv ?? 'production';
	const meta = { ...corpus.settings[item.settings ?? 'none'], ...item.meta };
	const captcha = new CaptchaService(http, {
		fetch: async () => meta,
		update: async patch => { events.push({ updateMeta: patch }); },
	}, logger);
	switch (item.operation) {
		case 'signin-flow':
		case 'signup':
			return runApi(captcha, meta);
		case 'get':
			return captcha.get();
		case 'save': {
			const result = await captcha.save(item.provider, item.params);
			return result.success ? result : { success: false, error: describeError(result.error) };
		}
		case 'verify': {
			const suffix = item.provider[0].toUpperCase() + item.provider.slice(1);
			const args = item.provider === 'testcaptcha' ? [item.token] : [corpus.credentials.secret, item.token];
			if (item.provider === 'mcaptcha') args.splice(1, 0, corpus.credentials.siteKey, corpus.credentials.instanceUrl);
			try {
				await captcha[`verify${suffix}`](...args);
				return { success: true };
			} catch (error) {
				return { success: false, error: describeError(error) };
			}
		}
		default:
			throw new Error(`unknown case operation: ${item.operation}`);
	}
}

const cases = [];
try {
	for (item of corpus.cases) {
		events = [];
		cases.push({ id: item.id, result: await runCase(), events });
	}
} finally {
	await new Promise(done => server.close(done));
}
const output = JSON.stringify({
	upstreamRevision: pin,
	corpusSha256: sha(corpusBytes),
	probeSha256: sha(readFileSync(new URL('source-probe.mjs', import.meta.url))),
	sources,
	dependencyVersions,
	cases,
}, null, 2) + '\n';
const target = new URL('observations.json', import.meta.url);
if (mode === '--write') {
	writeFileSync(target, output);
} else {
	assert.equal(readFileSync(target, 'utf8'), output, 'Captcha source observations drift');
}
console.log(`${cases.length} Captcha cases ${mode} PASS (${process.version})`);
