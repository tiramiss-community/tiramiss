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
const { In, DataSource, EntitySchema } = require('typeorm');
const pin = '8e07cf085adf7009583d234a208e30436f020e26';
const manifest = [];
const globals = { In, DriveService: { InvalidFileNameError: class extends Error {}, NoSuchFolderError: class extends Error {}, CannotUnmarkSensitiveError: class extends Error {} }, ApiError: class extends Error { constructor(meta) { super(meta.message); Object.assign(this, meta); } } };
function source(path) {
 const bytes = execFileSync('git', ['show', `${pin}:${path}`]);
 manifest.push({ path, sha256: createHash('sha256').update(bytes).digest('hex') });
 return ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
}
const evaluate = text => vm.runInNewContext(ts.transpile(`(${text})`, { target: ts.ScriptTarget.ES2022 }), globals);
const compile = (node, sf) => evaluate(`${node.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) ? 'async ' : ''}function(${node.parameters.map(p => p.getText(sf)).join(',')})${node.body.getText(sf)}`);
const postgres = source('packages/backend/src/postgres.ts');
let nullBehavior;
function visit(node) {
 if (ts.isPropertyAssignment(node) && node.name.getText(postgres) === 'invalidWhereValuesBehavior') nullBehavior = evaluate(node.initializer.getText(postgres));
 ts.forEachChild(node, visit);
}
visit(postgres);
assert.equal(nullBehavior.null, 'ignore');
const folderSchema = new EntitySchema({ name: 'folder_probe', columns: { id: { type: String, primary: true }, userId: { type: String, nullable: true } } });
const repositoryProbe = new DataSource({ type: 'postgres', entities: [folderSchema], invalidWhereValuesBehavior: nullBehavior });
await repositoryProbe.buildMetadatas();
const folderLookup = repositoryProbe.getRepository(folderSchema).createQueryBuilder('folder').setFindOptions({ where: { id: 'folder', userId: null } }).getQueryAndParameters();
assert.deepEqual(folderLookup[1], ['folder']);
assert.ok(!folderLookup[0].includes('IS NULL'));
const service = source('packages/backend/src/core/DriveService.ts');
const methods = Object.fromEntries(service.statements.find(n => ts.isClassDeclaration(n) && n.name.text === 'DriveService').members.filter(n => ts.isMethodDeclaration(n) && ['updateFile', 'moveFiles'].includes(n.name.getText(service))).map(n => [n.name.getText(service), compile(n, service)]));
const file = source('packages/backend/src/core/entities/DriveFileEntityService.ts');
const validateName = compile(file.statements.find(n => ts.isClassDeclaration(n) && n.name.text === 'DriveFileEntityService').members.find(n => n.name?.getText(file) === 'validateFileName'), file);
const ajv = new Ajv({ useDefaults: true }); ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);
const endpoints = {};
for (const [operation, name] of [['update', 'update'], ['moveBulk', 'move-bulk']]) {
 const sf = source(`packages/backend/src/server/api/endpoints/drive/files/${name}.ts`);
 const variable = name => sf.statements.flatMap(n => ts.isVariableStatement(n) ? [...n.declarationList.declarations] : []).find(n => n.name.getText(sf) === name).initializer.getText(sf);
 const ctor = sf.statements.find(ts.isClassDeclaration).members.find(ts.isConstructorDeclaration);
 const call = ctor.body.statements.find(n => ts.isExpressionStatement(n) && ts.isCallExpression(n.expression) && n.expression.expression.kind === ts.SyntaxKind.SuperKeyword).expression;
 endpoints[operation] = { meta: evaluate(variable('meta')), validate: ajv.compile(evaluate(variable('paramDef'))), handle: compile(call.arguments[2], sf) };
}
const corpusBytes = readFileSync(new URL('corpus.json', import.meta.url));
const corpus = JSON.parse(corpusBytes);
const observed = [];
for (const c of corpus.cases) {
 const rows = structuredClone(corpus.rows); const events = []; const audits = []; const trace = [];
 const matches = (row, where) => Object.entries(where).every(([key, value]) => (value == null && nullBehavior[value === null ? 'null' : 'undefined'] === 'ignore') || (value?._type === 'in' ? value._value.includes(row[key]) : row[key] === value));
 const files = { async findOneBy(where) { return structuredClone(rows.find(row => matches(row, where)) ?? null); }, async update(where, values) { trace.push('save'); if (c.fail === 'save') throw Error('save failed'); for (const row of rows.filter(row => typeof where === 'string' ? row.id === where : matches(row, where))) Object.assign(row, Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined))); } };
 const folders = { async findOneBy(where) { return corpus.folders.find(row => matches(row, where)) ?? null; }, async findOneByOrFail(where) { const row = await this.findOneBy(where); if (!row) throw Error('folder missing'); return row; } };
 const receiver = { driveFilesRepository: files, driveFoldersRepository: folders, roleService: { async isModerator(user) { return user.id === 'mod'; }, async getUserPolicies(id) { trace.push('policy'); return { alwaysMarkNsfw: c.always && id !== 'mod' }; } }, driveFileEntityService: { validateFileName: validateName, async pack(id) { trace.push('pack'); if (c.fail === 'pack') throw Error('pack failed'); const row = rows.find(row => row.id === id); return structuredClone(row); } }, globalEventService: { publishDriveStream(userId, type, body) { trace.push('event'); events.push({ userId, type, body }); } }, usersRepository: { async findOneByOrFail({ id }) { trace.push('owner'); if (c.fail === 'owner') throw Error('owner missing'); return { username: id, host: null }; } }, moderationLogService: { log(user, type, info) { trace.push('audit'); audits.push({ actorId: user.id, type, info }); } } };
 receiver.driveService = { updateFile: methods.updateFile.bind(receiver), moveFiles: methods.moveFiles.bind(receiver) };
 const endpoint = endpoints[c.operation]; globals.meta = endpoint.meta; let result, error;
 try { if (!endpoint.validate(c.input)) error = { code: 'INVALID_PARAM' }; else result = await endpoint.handle.call(receiver, structuredClone(c.input), { id: c.actor }); } catch (e) { assert.notEqual(e.name, 'ReferenceError'); error = e.code ? { code: e.code, id: e.id } : { message: e.message }; }
 observed.push({ id: c.id, expected: JSON.parse(JSON.stringify({ ...(result === undefined ? {} : { result }), ...(error ? { error } : {}), rows, events, audits, trace })) });
}
const output = JSON.stringify({ upstreamCommit: pin, manifest, nullOwnerFolderLookup: { invalidWhereValuesBehavior: nullBehavior, sql: folderLookup[0], parameters: folderLookup[1] }, corpusSha256: createHash('sha256').update(corpusBytes).digest('hex'), doubles: ['Repositories use in-memory rows with the pinned postgres.ts null-ignore configuration (also checked by a real TypeORM query builder), pack returns the saved row; role policies and moderation are explicit doubles. Common API gate is outside this source-method probe.'], cases: observed }, null, 2) + '\n';
if (process.argv[2] === '--write') writeFileSync(new URL('observations.json', import.meta.url), output); else { assert.equal(process.argv[2], '--check'); assert.equal(readFileSync(new URL('observations.json', import.meta.url), 'utf8'), output); }
console.log(`drive-file-update source: ${observed.length} cases ${process.argv[2]}`);
