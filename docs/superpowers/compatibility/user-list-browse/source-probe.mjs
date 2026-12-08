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
for (const operation of ['show', 'list', 'favorite', 'unfavorite']) {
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
source('packages/backend/src/models/UserListFavorite.ts');
source('packages/backend/src/server/api/ApiCallService.ts');
const corpusBytes = readFileSync(new URL('./corpus.json', import.meta.url));
const corpus = JSON.parse(corpusBytes);
const cases = [];
for (const item of corpus.cases) {
 const rows = structuredClone(item.rows);
 let favorites = structuredClone(item.favorites);
 const matches = (row, where) => Object.entries(where).every(([key, value]) => row[key] === value);
 const repository = read => ({
  async findOneBy(where) { return read().find(row => matches(row, where)) ?? null; },
  async findBy(where) { return read().filter(row => matches(row, where)); },
  async countBy(where) { return (await this.findBy(where)).length; },
  async exists({ where }) { return (await this.findOneBy(where)) !== null; },
 });
 const lists = repository(() => rows);
 const favoriteRepo = { ...repository(() => favorites), async insert(row) { favorites.push(row); }, async delete(where) { favorites = favorites.filter(row => !matches(row, where)); } };
 const idService = { gen: () => corpus.newId, parse: id => ({ date: new Date(946684800000 + parseInt(id.slice(0, 8), 36)) }) };
 const packer = { userListsRepository: lists, userListMembershipsRepository: repository(() => item.memberships), idService };
 let result, error;
 try {
  const params = structuredClone(item.input);
  if (!schemas[item.operation](params)) error = { code: 'INVALID_PARAM' };
  else result = await handlers[item.operation].call({ userListsRepository: lists, usersRepository: repository(() => item.users), userListFavoritesRepository: favoriteRepo, idService, userListEntityService: { pack: row => pack.call(packer, row) } }, params, item.actor === null ? null : { id: item.actor });
 } catch (caught) { assert.notEqual(caught.name, 'ReferenceError'); error = caught.code ? { code: caught.code, id: caught.id } : { message: caught.message }; }
 cases.push({ id: item.id, ...(error ? { error } : {}), ...(result !== undefined ? { result } : {}), favorites });
}
const output = JSON.stringify({ upstreamCommit: pin, manifest, corpusSha256: sha(corpusBytes), doubles: corpus.doubles, access: metadata, cases }, null, 2) + '\n';
const target = new URL('./observations.json', import.meta.url);
if (process.argv[2] === '--write') writeFileSync(target, output);
else { assert.equal(process.argv[2], '--check'); assert.equal(readFileSync(target, 'utf8'), output); }
console.log(`user-list-browse fixed source: ${cases.length} cases ${process.argv[2]}`);
