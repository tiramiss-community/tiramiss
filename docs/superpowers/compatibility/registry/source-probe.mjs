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
const { Ajv } = require('ajv');
const pin = '8e07cf085adf7009583d234a208e30436f020e26';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const root = new URL('../../../../', import.meta.url);
const git = (...args) => execFileSync('git', args, { cwd: root });
const manifest = [];
function source(path) {
 const bytes = git('show', `${pin}:${path}`);
 manifest.push({ path, gitBlob: git('rev-parse', `${pin}:${path}`).toString().trim(), sha256: sha(bytes) });
 return ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
}
class ApiError extends Error { constructor(meta) { super(meta.message); this.code = meta.code; this.id = meta.id; } }
class FixedDate extends Date { constructor(...args) { super(...(args.length ? args : ['2026-12-03T00:00:00.000Z'])); } }
const globals = { ApiError, Date: FixedDate };
const evaluate = text => vm.runInNewContext(ts.transpile(text, { target: ts.ScriptTarget.ES2022 }), globals);
const serviceSource = source('packages/backend/src/core/RegistryApiService.ts');
const methods = serviceSource.statements.find(ts.isClassDeclaration).members.filter(ts.isMethodDeclaration).map(method => `async ${method.name.getText(serviceSource)}(${method.parameters.map(p => p.getText(serviceSource)).join(',')}) ${method.body.getText(serviceSource)}`);
const Service = evaluate(`(class { ${methods.join('\n')} })`);
const operations = ['get', 'get-all', 'get-detail', 'keys', 'keys-with-type', 'remove', 'scopes-with-domain', 'set'];
const handlers = new Map();
const schemas = new Map();
const access = {};
for (const operation of operations) {
 const sf = source(`packages/backend/src/server/api/endpoints/i/registry/${operation}.ts`);
 const variables = sf.statements.flatMap(n => ts.isVariableStatement(n) ? [...n.declarationList.declarations] : []);
 const meta = evaluate(`(${variables.find(n => n.name.getText(sf) === 'meta').initializer.getText(sf)})`);
 globals.meta = meta;
 const schema = evaluate(`(${variables.find(n => n.name.getText(sf) === 'paramDef').initializer.getText(sf)})`);
 const ctor = sf.statements.find(ts.isClassDeclaration).members.find(ts.isConstructorDeclaration);
 const callback = ctor.body.statements.find(n => ts.isExpressionStatement(n) && ts.isCallExpression(n.expression) && n.expression.expression.kind === ts.SyntaxKind.SuperKeyword).expression.arguments[2];
 // Each callback closes over its own endpoint metadata.
 handlers.set(operation, evaluate(`((meta) => async function(${callback.parameters.map(p => p.getText(sf)).join(',')}) ${callback.body.getText(sf)})`)(meta));
 schemas.set(operation, new Ajv({ useDefaults: true }).compile(schema));
 access[operation] = { requireCredential: meta.requireCredential, ...(meta.kind ? { kind: meta.kind } : {}), ...(meta.secure ? { secure: meta.secure } : {}) };
}
source('packages/backend/src/models/RegistryItem.ts');
const corpusBytes = readFileSync(new URL('./corpus.json', import.meta.url));
const corpus = JSON.parse(corpusBytes);
let rows = [], counter = 0, failure;
const events = [];
const fail = operation => { if (failure === operation) throw Error(`${operation} unavailable`); };
const matches = (row, key, value) => JSON.stringify(row[key]) === JSON.stringify(value);
const repository = {
 createQueryBuilder() {
  let predicates = [], deleting = false;
  const query = {
   select() { return query; },
   where(sql, params = {}) { predicates = []; return query.andWhere(sql, params); },
   andWhere(sql, params = {}) {
    const key = sql.match(/(?:item\.)?(domain|userId|key|scope)/)[1];
    const value = sql.includes('IS NULL') ? null : params[key];
    predicates.push(row => matches(row, key, value)); return query;
   },
   async getOne() { fail('find'); return rows.find(row => predicates.every(p => p(row))) ?? null; },
   async getMany() { fail('find'); return rows.filter(row => predicates.every(p => p(row))); },
   delete() { deleting = true; return query; },
   async execute() { assert(deleting); fail('delete'); rows = rows.filter(row => !predicates.every(p => p(row))); },
  }; return query;
 },
 async insert(row) { fail('insert'); rows.push(structuredClone(row)); },
 async update(id, change) { fail('update'); rows = rows.map(row => row.id === id ? { ...row, ...structuredClone(change) } : row); },
};
const service = new Service();
service.registryItemsRepository = repository;
service.idService = { gen: () => `row${++counter}` };
service.globalEventService = { publishMainStream: (userId, type, body) => events.push({ userId, type, body: structuredClone(body) }) };
const observations = [];
for (const step of corpus.steps) {
 failure = step.fail;
 const input = structuredClone(step.input);
 let value, error;
 try {
  if (!schemas.get(step.operation)(input)) error = { code: 'INVALID_PARAM' };
  else value = await handlers.get(step.operation).call({ registryApiService: service }, input, { id: step.userId }, step.tokenId ? { id: step.tokenId } : null);
 } catch (caught) {
  assert.notEqual(caught.name, 'ReferenceError');
  error = caught.code ? { code: caught.code, id: caught.id, message: caught.message } : { message: caught.message };
 }
 observations.push({ id: step.id, ...(error ? { error } : { status: value == null ? 204 : 200, ...(value == null ? {} : { value }) }), rows: structuredClone(rows), events: structuredClone(events) });
}
const output = JSON.stringify({ upstreamCommit: pin, manifest, corpusSha256: sha(corpusBytes), doubles: ['Repository QueryBuilder, insert/update/delete in memory; no PostgreSQL', 'Date and generated ID', 'Main stream publication records; no Redis', 'Literal endpoint callbacks and schemas; no upstream full HTTP gate'], access, observations }, null, 2) + '\n';
const target = new URL('./observations.json', import.meta.url);
if (process.argv[2] === '--write') writeFileSync(target, output);
else { assert.equal(process.argv[2], '--check'); assert.equal(readFileSync(target, 'utf8'), output); }
console.log(`registry fixed source: ${observations.length} observations ${process.argv[2]}`);
