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
class ApiError extends Error {
	constructor(meta) { super(meta.message); this.code = meta.code; this.id = meta.id; }
}
const globals = { ApiError };
function evaluate(text) {
	return vm.runInNewContext(ts.transpile(text, { target: ts.ScriptTarget.ES2022 }), globals);
}

const handlers = {};
const metadata = {};
const schemas = {};
for (const operation of ['create', 'update', 'delete']) {
 const sf = source(`packages/backend/src/server/api/endpoints/users/lists/${operation}.ts`);
 const variables = sf.statements.flatMap(n => ts.isVariableStatement(n) ? [...n.declarationList.declarations] : []);
 const meta = evaluate(`(${variables.find(n => n.name.getText(sf) === 'meta').initializer.getText(sf)})`);
 const schema = evaluate(`(${variables.find(n => n.name.getText(sf) === 'paramDef').initializer.getText(sf)})`);
 const ctor = sf.statements.find(ts.isClassDeclaration).members.find(ts.isConstructorDeclaration);
 const callback = ctor.body.statements.find(n => ts.isExpressionStatement(n) && ts.isCallExpression(n.expression) && n.expression.expression.kind === ts.SyntaxKind.SuperKeyword).expression.arguments[2];
 // Keep each endpoint's lexical meta separate, as in its original module.
 handlers[operation] = vm.runInNewContext(ts.transpile(`(async function(${callback.parameters.map(p => p.getText(sf)).join(',')}) ${callback.body.getText(sf)})`, { target: ts.ScriptTarget.ES2022 }), { ApiError, meta });
 metadata[operation] = { requireCredential: meta.requireCredential, kind: meta.kind, prohibitMoved: meta.prohibitMoved ?? false };
 const ajv = new Ajv({ useDefaults: true });
 ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);
 schemas[operation] = ajv.compile(schema);
}
const sf = source('packages/backend/src/core/entities/UserListEntityService.ts');
const packNode = sf.statements.find(ts.isClassDeclaration).members.find(n => n.name?.getText(sf) === 'pack');
const pack = evaluate(`(async function(${packNode.parameters.map(p => p.getText(sf)).join(',')}) ${packNode.body.getText(sf)})`);
source('packages/backend/src/models/_.ts');
source('packages/backend/src/server/api/ApiCallService.ts');
source('packages/backend/src/models/UserList.ts');
source('packages/backend/src/models/UserListMembership.ts');
const corpusBytes = readFileSync(new URL('./corpus.json', import.meta.url));
const corpus = JSON.parse(corpusBytes);
const cases = [];
for (const item of corpus.cases) {
 let rows = structuredClone(item.rows);
 let memberships = structuredClone(item.memberships ?? []);
 const matches = (row, where) => Object.entries(where).every(([key, value]) => row[key] === value);
 const fail = op => { if (item.fail === op) throw Error(`${op} unavailable`); };
 const repo = {
  async countBy(where) { return rows.filter(row => matches(row, where)).length; },
  async findOneBy(where) { return rows.find(row => matches(row, where)) ?? null; },
  async findOneByOrFail(where) { const row = await this.findOneBy(where); assert(row); return row; },
  async insertOne(row) { fail('insert'); const saved = { ...row, isPublic: false }; rows.push(saved); return saved; },
  async update(id, change) { fail('update'); if (Object.values(change).every(value => value === undefined)) throw new (require('typeorm').UpdateValuesMissingError)(); rows = rows.map(row => row.id === id ? { ...row, ...Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined)) } : row); },
  async delete(id) { fail('delete'); rows = rows.filter(row => row.id !== id); memberships = memberships.filter(row => row.userListId !== id); },
 };
 const idService = { gen: () => corpus.newId, parse: id => ({ date: new Date(946684800000 + parseInt(id.slice(0, 8), 36)) }) };
 const packer = { userListsRepository: repo, userListMembershipsRepository: { async findBy(where) { return memberships.filter(row => matches(row, where)); } }, idService };
 let result, error;
 try {
  const params = structuredClone(item.input);
  if (!schemas[item.operation](params)) error = { code: 'INVALID_PARAM' };
  else result = await handlers[item.operation].call({ userListsRepository: repo, idService, roleService: { getUserPolicies: async () => ({ userListLimit: item.limit ?? 10 }) }, userListEntityService: { pack: row => pack.call(packer, row) } }, params, { id: corpus.actorId });
 } catch (caught) { assert.notEqual(caught.name, 'ReferenceError'); error = caught.code ? { code: caught.code, id: caught.id } : { message: caught.message }; }
 cases.push({ id: item.id, ...(error ? { error } : {}), ...(result ? { result } : {}), rows, memberships });
}
const output = JSON.stringify({ upstreamCommit: pin, manifest, corpusSha256: sha(corpusBytes), doubles: corpus.doubles, access: metadata, cases }, null, 2) + '\n';
const target = new URL('./observations.json', import.meta.url);
if (process.argv[2] === '--write') writeFileSync(target, output);
else { assert.equal(process.argv[2], '--check'); assert.equal(readFileSync(target, 'utf8'), output); }
console.log(`user-lists fixed source: ${cases.length} cases ${process.argv[2]}`);
