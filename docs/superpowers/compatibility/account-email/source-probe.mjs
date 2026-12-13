/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
	fakeSmtp, fakeValidator, fixtureCertificate, fixtureEmail, fixtureUrl,
	installFixtureDns, observeDelivery, validationRequest, validationSettings,
} from '../../../../packages/backend-next/test/helpers/email-fakes.ts';

const revision = '8e07cf085adf7009583d234a208e30436f020e26';
const upstream = process.env.BACKEND_NEXT_UPSTREAM_PATH ?? process.cwd();
const require = createRequire(new URL('../../../../packages/backend-next/package.json', import.meta.url));
const ts = require('typescript');
const sourceHashes = {};
const readSource = path => {
	const source = execFileSync('git', ['-C', upstream, 'show', `${revision}:packages/backend/src/${path}`], { encoding: 'utf8' });
	sourceHashes[path] = createHash('sha256').update(source).digest('hex');
	return source;
};

function run(source, bindings = {}) {
	const { outputText } = ts.transpileModule(source, { compilerOptions: {
		target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, experimentalDecorators: true, esModuleInterop: true,
	} });
	const exports = {};
	new Function('require', 'exports', outputText)(name => bindings[name] ?? require(name), exports);
	return exports;
}

const bindThis = () => {};
const nest = { Inject: () => () => {}, Injectable: () => () => {} };
const serviceDouble = {
	'@nestjs/common': nest,
	'@/di-symbols.js': { DI: {} },
	'@/decorators.js': { bindThis },
};
const utility = readSource('core/UtilityService.ts');
const utilityTree = ts.createSourceFile('UtilityService.ts', utility, ts.ScriptTarget.Latest, true);
const utilityClass = utilityTree.statements.find(ts.isClassDeclaration);
const methods = utilityClass.members.filter(member => ['validateEmailFormat', 'isBlockedHost'].includes(member.name?.getText()));
assert.equal(methods.length, 2);
const { UtilityService } = run(`import { bindThis } from '@/decorators.js'; export class UtilityService { ${methods.map(method => method.getText()).join('\n')} }`, serviceDouble);
const { EmailService } = run(readSource('core/EmailService.ts'), {
	...serviceDouble,
	'@/core/UtilityService.js': { UtilityService },
	'@/core/LoggerService.js': {},
	'@/core/HttpRequestService.js': {},
	'@/misc/escape-html.js': run(readSource('misc/escape-html.ts')),
});
const { ApiError } = run(readSource('server/api/error.ts'));
const endpointBase = run(readSource('server/api/endpoint-base.ts'), {
	'./error.js': { ApiError },
});
const endpoint = run(readSource('server/api/endpoints/email-address/available.ts'), {
	'@nestjs/common': nest,
	'@/server/api/endpoint-base.js': endpointBase,
	'@/core/EmailService.js': { EmailService },
});
assert.equal(endpoint.meta.requireCredential, false);
assert.equal(endpoint.meta.allowGet, undefined);

const callerPaths = [
	'core/AbuseReportNotificationService.ts',
	'queue/processors/CheckModeratorsActivityProcessorService.ts',
	'queue/processors/DeleteAccountProcessorService.ts',
	'server/api/SigninService.ts',
	'server/api/SignupApiService.ts',
	'server/api/endpoints/admin/send-email.ts',
	'server/api/endpoints/i/update-email.ts',
	'server/api/endpoints/request-reset-password.ts',
];

function callSites(path) {
	const source = ts.createSourceFile(path, readSource(path), ts.ScriptTarget.Latest, true);
	const callers = [];
	function visit(node) {
		if (ts.isCallExpression(node) && node.expression.getText().endsWith('.emailService.sendEmail')) {
			const parent = node.parent;
			const usage = ts.isAwaitExpression(parent) ? 'awaited' : ts.isReturnStatement(parent) ? 'returned' : 'detached';
			if (usage === 'returned') {
				let ancestor = parent.parent;
				while (ancestor && !ts.isAwaitExpression(ancestor)) {
					ancestor = ancestor.parent;
				}
				assert.ok(ancestor && ts.isCallExpression(ancestor.expression));
				assert.equal(ancestor.expression.expression.getText(), 'Promise.all');
			}
			callers.push({ path, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, usage });
		}
		ts.forEachChild(node, visit);
	}
	visit(source);
	return callers;
}

const corpus = JSON.parse(readFileSync(new URL('corpus.json', import.meta.url)));
const dns = installFixtureDns();
const validator = await fakeValidator();
const certificate = fixtureCertificate();
const validate = [];
const smtp = [];
const logger = { getLogger: () => ({ info() {}, error() {} }) };
const config = { url: fixtureUrl, host: new URL(fixtureUrl).host };
try {
	for (const row of corpus.validation) {
		const sent = [];
		const count = [];
		dns.domains.length = 0;
		validator.reset(row.response);
		const service = new EmailService(config, validationSettings(row, validator.origin), {
			countBy(query) {
				count.push(query);
				return Number(query.emailVerified && query.email === 'used@example.test');
			},
		}, logger, new UtilityService(), {
			async send(url, options) {
				sent.push(validationRequest(url, options.method, options.headers, options.isLocalAddressAllowed));
				const target = new URL(url);
				const response = await fetch(validator.origin + target.pathname + target.search, {
					method: options.method, headers: options.headers,
				});
				if (!response.ok) {
					throw new Error(String(response.status));
				}
				return response;
			},
		});
		const api = new endpoint.default(service);
		let status = 200;
		let body;
		try {
			body = await api.exec(row.input, null, null);
		} catch (err) {
			const error = err instanceof ApiError ? err : new ApiError();
			status = error.httpStatusCode ?? 400;
			body = { error: { message: error.message, code: error.code, id: error.id, kind: error.kind, info: error.info } };
		}
		validate.push({ id: row.id, status, body, count, sent, requests: [...validator.requests], dns: [...dns.domains] });
	}

	for (const row of corpus.smtp) {
		const server = await fakeSmtp(row, certificate);
		try {
			const service = new EmailService({ ...config, proxySmtp: server.proxyUrl }, server.settings, {}, logger, new UtilityService(), {});
			const result = await observeDelivery(() => service.sendEmail(fixtureEmail.to, fixtureEmail.subject, fixtureEmail.html, fixtureEmail.text));
			smtp.push({ id: row.id, ...result, events: server.events });
		} finally {
			await server.close();
		}
	}
} finally {
	await validator.close();
	certificate.restore();
	dns.restore();
}

const output = JSON.stringify({ revision, callers: callerPaths.flatMap(callSites), sourceHashes, validation: validate, smtp }, null, 2) + '\n';
const path = new URL('observations.json', import.meta.url);
if (process.argv.includes('--write')) {
	writeFileSync(path, output);
} else {
	assert.equal(output, readFileSync(path, 'utf8'));
	console.log(`${validate.length} validation, ${smtp.length} SMTP and ${callerPaths.length} caller files matched`);
}
