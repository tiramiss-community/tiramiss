/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fakeSmtp, fixtureCertificate, fixtureUrl } from '../../../../packages/backend-next/test/helpers/email-fakes.ts';

const revision = '8e07cf085adf7009583d234a208e30436f020e26';
const upstream = process.env.BACKEND_NEXT_UPSTREAM_PATH ?? process.cwd();
const require = createRequire(new URL('../../../../packages/backend-next/package.json', import.meta.url));
const ts = require('typescript');
const fastify = require('fastify');
const sourceHashes = {};
const moduleBindings = {
	'@nestjs/common': { Inject: () => () => {}, Injectable: () => () => {} },
	'@/di-symbols.js': { DI: {} },
};
function load(path, modules = {}) {
	const source = execFileSync('git', ['-C', upstream, 'show', `${revision}:packages/backend/src/${path}`], { encoding: 'utf8' });
	sourceHashes[path] = createHash('sha256').update(source).digest('hex');
	const { outputText } = ts.transpileModule(source, { compilerOptions: {
		target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, experimentalDecorators: true, esModuleInterop: true,
	} });
	const exports = {};
	new Function('require', 'exports', outputText)(name => modules[name] ?? moduleBindings[name] ?? require(name), exports);
	return exports;
}

moduleBindings['@/decorators.js'] = load('decorators.ts');
moduleBindings['./error.js'] = load('server/api/error.ts');
moduleBindings['./AuthenticateService.js'] = load('server/api/AuthenticateService.ts', {
	'@/misc/cache.js': {
		MemoryKVCache: class {
			fetch(_key, read) { return read(); }
			dispose() {}
		},
	},
	'@/misc/token.js': load('misc/token.ts', { '@/misc/secure-rndstr.js': {} }),
	'@/core/CacheService.js': {},
});
const { ApiCallService } = load('server/api/ApiCallService.ts', {
	'@/misc/get-ip-hash.js': {},
	'@/misc/create-temp.js': {},
	'@/core/RoleService.js': {},
	'@/core/telemetry/TelemetryService.js': {},
	'./RateLimiterService.js': {},
	'./ApiLoggerService.js': {},
});
const email = load('core/EmailService.ts', {
	'@/core/LoggerService.js': {},
	'@/core/UtilityService.js': {},
	'@/core/HttpRequestService.js': {},
	'@/misc/escape-html.js': load('misc/escape-html.ts'),
});
const endpoint = load('server/api/endpoints/admin/send-email.ts', {
	'@/server/api/endpoint-base.js': load('server/api/endpoint-base.ts'),
	'@/core/EmailService.js': email,
});
const name = 'admin/send-email';
const { ApiServerService } = load('server/api/ApiServerService.ts', {
	'./endpoints.js': [{ name, meta: endpoint.meta, params: endpoint.paramDef }],
});

const rows = JSON.parse(readFileSync(new URL('corpus.json', import.meta.url)));
const roleAssignments = {
	moderator: [{ isModerator: true }],
	administrator: [{ isAdministrator: true }],
	suspended: [{ isAdministrator: true }],
};
const users = ['root', 'ordinary', 'moderator', 'administrator', 'suspended', 'expired']
	.map((id, i) => ({ id, token: `native${String(i).padStart(10, '0')}`, isSuspended: id === 'suspended' }));
const permission = 'write:admin:send-email';
const accessTokens = [
	{ token: 'read-scope-fixture-token', userId: 'root', permission: ['read:admin:roles'] },
	{ token: 'ordinary-no-scope-fixture-token', userId: 'ordinary', permission: [] },
	{ token: 'app-read-fixture-token', userId: 'root', permission: [permission], appId: 'app' },
	{ token: 'mail-scope-fixture-token', userId: 'moderator', permission: [permission] },
];
const tokens = {
	...Object.fromEntries(users.map(user => [user.id, user.token])),
	invalid: 'invalid-token-120',
	readScope: accessTokens[0].token,
	ordinaryNoScope: accessTokens[1].token,
	appRead: accessTokens[2].token,
	mailScope: accessTokens[3].token,
};
const cache = { fetch: (_key, read) => read() };
const authentication = new moduleBindings['./AuthenticateService.js'].AuthenticateService({
	findOneBy: async query => users.find(user => Object.entries(query).every(([key, value]) => user[key] === value)) ?? null,
}, {
	findOne: async ({ where }) => accessTokens.find(token => where.some(query => Object.entries(query).every(([key, value]) => token[key] === value))) ?? null,
	update: async () => {},
}, {
	findOneByOrFail: async () => ({ id: 'app', permission: ['read:admin:roles'] }),
}, {
	localUserByNativeTokenCache: cache, localUserByIdCache: cache,
});

const logger = { info() {}, error() {}, write() {}, warn() {} };
const meta = { rootUserId: 'root', enableIpLogging: false };
const config = { url: fixtureUrl, host: new URL(fixtureUrl).host };
const caller = new ApiCallService(meta, config, {}, authentication, {}, {
	getUserRoles: async id => roleAssignments[id] ?? [],
}, { logger }, {
	startSpan: (_name, run) => run(),
	captureMessage() {},
});
const sender = new email.EmailService(config, meta, {}, { getLogger: () => logger }, {}, {});
const api = new endpoint.default(sender);
const router = new ApiServerService({ get: key => {
	assert.equal(key, 'ep:' + name);
	return api;
} }, config, {}, {}, {}, caller, {}, {}, {});
const server = fastify();
const certificate = fixtureCertificate();
const observations = [];
try {
	await server.register(router.createServer, { prefix: '/api' });
	const origin = await server.listen({ host: '127.0.0.1', port: 0 });
	for (const row of rows) {
		const smtp = await fakeSmtp(row, certificate);
		try {
			Object.assign(meta, smtp.settings);
			const token = row.actor === null ? null : tokens[row.actor];
			assert.notEqual(token, undefined);
			const response = await fetch(origin + '/api/' + name, {
				method: row.method ?? 'POST',
				headers: {
					...(row.input === null ? {} : { 'Content-Type': 'application/json' }),
					...(row.bearer ? { Authorization: `Bearer ${token}` } : {}),
				},
				body: row.input === null ? undefined : JSON.stringify({ ...row.input, ...(row.bearer ? {} : { i: token }) }),
			});
			const raw = await response.text();
			const body = raw === '' ? null : JSON.parse(raw);
			const diagnostic = body?.error?.info?.e;
			if (diagnostic) {
				assert.match(diagnostic.id, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
				diagnostic.id = '<uuid>';
			}
			observations.push({
				id: row.id, status: response.status, authenticate: response.headers.get('www-authenticate'),
				cacheControl: response.headers.get('cache-control'), body, smtp: smtp.events,
			});
		} finally {
			await smtp.close();
		}
	}
} finally {
	await server.close();
	caller.dispose();
	authentication.dispose();
	certificate.restore();
}

const output = JSON.stringify({ revision, sourceHashes, observations }, null, 2) + '\n';
const path = new URL('observations.json', import.meta.url);
if (process.argv.includes('--write')) {
	writeFileSync(path, output);
} else {
	assert.equal(output, readFileSync(path, 'utf8'));
	console.log(`${observations.length} fixed listening HTTP and SMTP cases matched`);
}
