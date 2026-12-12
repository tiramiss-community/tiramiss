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
import { createTestDatabase } from '../../../../../packages/backend-next/test/helpers/database.ts';
import { createDataSource } from '../../../../../packages/backend-next/built/platform/database/data-source.js';
import { migrateDatabase } from '../../../../../packages/backend-next/built/platform/database/migrate.js';
import { MiUser, MiWebhook } from '../../../../../packages/backend-upstream/built/exports/entities.js';

const root = new URL('../../../../../', import.meta.url);
const require = createRequire(new URL('packages/backend-next/package.json', root));
const ts = require('typescript');
const { Ajv } = require('ajv');
const corpusBytes = readFileSync(new URL('./corpus.json', import.meta.url));
const corpus = JSON.parse(corpusBytes);
assert.equal(new Set(corpus.cases.map(item => item.id)).size, corpus.cases.length);
const hash = value => createHash('sha256').update(value).digest('hex');
const files = [];
function source(path) {
	const bytes = execFileSync('git', ['show', `${corpus.upstreamCommit}:${path}`], { cwd: root });
	files.push({ path, sha256: hash(bytes) });
	return ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
}
function compile(code, globals) {
	return vm.runInNewContext(ts.transpile(`(${code})`, { target: ts.ScriptTarget.ES2022 }), globals);
}
function variable(tree, name) {
	return tree.statements.filter(ts.isVariableStatement).flatMap(node => [...node.declarationList.declarations]).find(node => node.name.getText(tree) === name).initializer.getText(tree);
}

class ApiError extends Error {
	constructor(meta, info) {
		super(meta.message);
		this.body = { message: meta.message, code: meta.code, id: meta.id, kind: meta.kind ?? 'client', ...(info ? { info } : {}) };
	}
}
const model = source('packages/backend/src/models/Webhook.ts');
const webhookEventTypes = compile(variable(model, 'webhookEventTypes'));
const models = source('packages/backend/src/models/_.ts');
const insertOne = compile(variable(models, 'miRepository')).insertOne;
const endpointBase = source('packages/backend/src/server/api/endpoint-base.ts');
const ctor = endpointBase.statements.find(ts.isClassDeclaration).members.find(ts.isConstructorDeclaration);
const globals = { ApiError, ajv: new Ajv({ useDefaults: true }) };
globals.ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);
const initEndpoint = compile(`function(meta, paramDef, cb) ${ctor.body.getText(endpointBase)}`, globals);

const endpoints = new Map();
for (const operation of ['create', 'delete', 'list', 'show', 'update']) {
	const tree = source(`packages/backend/src/server/api/endpoints/i/webhooks/${operation}.ts`);
	const scope = { ApiError, webhookEventTypes, meta: compile(variable(tree, 'meta'), { webhookEventTypes }) };
	const ctor = tree.statements.find(ts.isClassDeclaration).members.find(ts.isConstructorDeclaration);
	const callback = ctor.body.statements[0].expression.arguments[2];
	const handle = compile(`async function(${callback.parameters.map(param => param.getText(tree)).join(',')}) ${callback.body.getText(tree)}`, scope);
	endpoints.set(operation, {
		meta: scope.meta, params: compile(variable(tree, 'paramDef'), scope), handle,
	});
}

const db = await createTestDatabase();
const dataSource = createDataSource(db.config.database);
const cases = [];
try {
	await migrateDatabase(db.config.database);
	await dataSource.initialize();
	await dataSource.getRepository(MiUser).insert(['alice', 'bob', 'carol'].map(id => ({ id, username: id, usernameLower: id })));
	const repository = dataSource.getRepository(MiWebhook).extend({ insertOne });
	for (const item of corpus.cases) {
		await repository.clear();
		await repository.insert(corpus.rows.map(row => ({ ...row, latestSentAt: row.latestSentAt ? new Date(row.latestSentAt) : null })));
		const events = [];
		const receiver = {
			webhooksRepository: repository,
			roleService: { async getUserPolicies() { return { webhookLimit: item.limit ?? 3 }; } },
			idService: { gen: () => corpus.newId },
			globalEventService: { publishInternalEvent(type, body) { events.push({ type, body }); } },
		};
		const { meta, params, handle } = endpoints.get(item.operation);
		assert.equal(meta.requireCredential, true);
		assert.equal(meta.kind, ['list', 'show'].includes(item.operation) ? 'read:account' : 'write:account');
		const endpoint = {};
		initEndpoint.call(endpoint, meta, params, handle.bind(receiver));
		const input = Object.fromEntries(Object.entries(item.input).map(([key, value]) => [key, typeof value?.repeat === 'number' ? 'x'.repeat(value.repeat) : value]));
		const observation = { id: item.id };
		try {
			const result = await endpoint.exec(input, { id: item.actor ?? 'alice' });
			observation.status = result === undefined ? 204 : 200;
			if (result !== undefined) {
				observation.result = result;
			}
		} catch (error) {
			assert.ok(error instanceof ApiError || error.name === 'UpdateValuesMissingError', error.stack);
			observation.status = error instanceof ApiError ? 400 : 500;
			observation.error = error instanceof ApiError ? error.body : { code: 'INTERNAL_ERROR', type: error.name };
		}
		observation.rows = await repository.find({ order: { id: 'ASC' } });
		observation.events = events;
		cases.push(observation);
	}
} finally {
	if (dataSource.isInitialized) {
		await dataSource.destroy();
	}
	await db.close();
}
const target = new URL('./observations.json', import.meta.url);
const output = `{
  "upstreamCommit": ${JSON.stringify(corpus.upstreamCommit)},
  "corpusSha256": "${hash(corpusBytes)}",
  "sources": ${JSON.stringify(files)},
  "cases": [
    ${cases.map(item => JSON.stringify(item)).join(',\n    ')}
  ]
}
`;
if (process.argv[2] === '--write') {
	writeFileSync(target, output);
} else {
	assert.equal(process.argv[2], '--check');
	assert.equal(readFileSync(target, 'utf8'), output);
}
console.log(`user webhook settings: ${cases.length} fixed-source cases ${process.argv[2]}`);
