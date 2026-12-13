import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const root = new URL('../../../../../', import.meta.url);
const require = createRequire(new URL('packages/backend-next/package.json', root));
const ts = require('typescript');
const { Ajv } = require('ajv');
const corpusBytes = readFileSync(new URL('./corpus.json', import.meta.url));
const corpus = JSON.parse(corpusBytes);
const sources = [];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const now = Date.parse(corpus.now);

class FixedDate extends Date {
	constructor(...args) {
		super(...(args.length === 0 ? [now] : args));
	}
	static now() {
		return now;
	}
}

function source(path) {
	const bytes = execFileSync('git', ['show', `${corpus.upstreamCommit}:${path}`], { cwd: root });
	sources.push({ path, sha256: hash(bytes) });
	return ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
}

function run(code, globals = {}) {
	return vm.runInNewContext(ts.transpile(code, { target: ts.ScriptTarget.ES2022, experimentalDecorators: true }), {
		Date: FixedDate,
		...globals,
	});
}

function variable(tree, name) {
	return tree.statements.filter(ts.isVariableStatement).flatMap(node => [...node.declarationList.declarations])
		.find(node => node.name.getText(tree) === name).initializer.getText(tree);
}

function constructorOf(tree) {
	return tree.statements.find(ts.isClassDeclaration).members.find(ts.isConstructorDeclaration);
}

function method(tree, name, globals) {
	const node = tree.statements.find(ts.isClassDeclaration).members.find(member => member.name?.getText(tree) === name);
	const params = node.parameters.map(param => param.name.getText(tree)).join(',');
	const prefix = node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.AsyncKeyword) ? 'async ' : '';
	return run(`(${prefix}function(${params}) ${node.body.getText(tree)})`, globals);
}

class ApiError extends Error {
	constructor(meta, info) {
		super(meta.message);
		this.body = { message: meta.message, code: meta.code, id: meta.id, kind: meta.kind ?? 'client', ...(info ? { info } : {}) };
	}
}

const testSource = source('packages/backend/src/core/WebhookTestService.ts');
const declarations = testSource.statements.filter(statement => !ts.isImportDeclaration(statement)).map(statement => statement.getText(testSource));
const WebhookTestService = run(declarations.join('\n').replace('export class ', 'class ') + '\nWebhookTestService;', {
	Injectable: () => value => value,
	bindThis: () => {},
});
const webhookEventTypes = run(variable(source('packages/backend/src/models/Webhook.ts'), 'webhookEventTypes'));
const endpoint = source('packages/backend/src/server/api/endpoints/i/webhooks/test.ts');
const meta = run(`(${variable(endpoint, 'meta')})`, { ms: value => {
	assert.equal(value, '15min');
	return 900000;
} });
const params = run(`(${variable(endpoint, 'paramDef')})`, { webhookEventTypes });
const callback = constructorOf(endpoint).body.statements[0].expression.arguments[2];
const handle = run(`(async function(ps, me) ${callback.body.getText(endpoint)})`, { ApiError, meta, WebhookTestService });
const base = source('packages/backend/src/server/api/endpoint-base.ts');
const ajv = new Ajv({ useDefaults: true });
ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);
const init = run(`(function(meta, paramDef, cb) ${constructorOf(base).body.getText(base)})`, { ajv, ApiError });
const enqueue = method(source('packages/backend/src/core/QueueService.ts'), 'userWebhookDeliver', { randomUUID: () => corpus.eventId });
const populate = method(source('packages/backend/src/core/CustomEmojiService.ts'), 'populateEmojis');
const status = source('packages/backend/src/misc/status-error.ts');
const StatusError = run(status.getText().replace('export class', 'class') + '\nStatusError;');
class UnrecoverableError extends Error {}
const processDelivery = method(source('packages/backend/src/queue/processors/UserWebhookDeliverProcessorService.ts'), 'process', {
	StatusError, Bull: { UnrecoverableError },
});

const cases = [];
for (const item of corpus.cases) {
	const hook = structuredClone(corpus.hook);
	const jobs = [];
	const service = new WebhookTestService(
		{ populateEmojis: populate },
		{ async fetchWebhooks(filter) {
			assert.equal(Object.keys(filter).join(','), 'ids');
			return filter.ids.includes(hook.id) ? [hook] : [];
		} },
		undefined,
		{ userWebhookDeliver: (...args) => enqueue.apply({ userWebhookDeliverQueue: { async add(name, data, opts) {
			jobs.push({ name, data, opts });
		} } }, args) },
	);
	const endpoint = {};
	init.call(endpoint, meta, params, handle.bind({ webhookTestService: service }));
	const observation = { id: item.id };
	try {
		await endpoint.exec(item.input, { id: item.actor ?? 'alice' });
		observation.status = 204;
	} catch (error) {
		assert.ok(error instanceof ApiError, error.stack);
		observation.status = 400;
		observation.error = error.body;
	}
	assert.deepEqual(hook, corpus.hook);
	assert.equal(jobs.length, item.deliveryStatus === undefined ? 0 : 1);
	if (jobs.length) {
		const [job] = jobs;
		observation.job = job;
		const { deliveryStatus } = item;
		const receiver = {
			logger: { debug() {} },
			config: { host: new URL(corpus.server).host, url: corpus.server },
			httpRequestService: { async send(url, { method, headers, body }) {
				observation.delivery = { url, method, headers, body: JSON.parse(body) };
				if (deliveryStatus >= 400) {
					throw new StatusError('fixture', deliveryStatus, 'Fixture');
				}
				return { status: deliveryStatus };
			} },
			webhooksRepository: { async update({ id }, { latestSentAt, latestStatus }) {
				observation.update = { id, latestSentAt: latestSentAt.toISOString(), latestStatus };
			} },
		};
		try {
			observation.result = await processDelivery.call(receiver, { data: job.data });
		} catch (error) {
			observation.result = error instanceof UnrecoverableError ? 'UnrecoverableError' : error.name;
		}
	}
	cases.push(observation);
}

const output = `{
  "upstreamCommit": ${JSON.stringify(corpus.upstreamCommit)},
  "corpusSha256": "${hash(corpusBytes)}",
  "sources": ${JSON.stringify(sources)},
  "access": ${JSON.stringify({ requireCredential: meta.requireCredential, secure: meta.secure, kind: meta.kind, limit: meta.limit })},
  "cases": [
    ${cases.map(item => JSON.stringify(item)).join(',\n    ')}
  ]
}
`;
const target = new URL('./observations.json', import.meta.url);
if (process.argv[2] === '--write') {
	writeFileSync(target, output);
} else {
	assert.equal(process.argv[2], '--check');
	assert.equal(readFileSync(target, 'utf8'), output);
}
console.log(`user webhook test delivery: ${cases.length} fixed-source cases ${process.argv[2]}`);
