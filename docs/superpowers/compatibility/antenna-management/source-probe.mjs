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
const root = new URL('../../../../', import.meta.url);
const require = createRequire(new URL('packages/backend-next/package.json', root));
const ts = require('typescript');
const { Ajv } = require('ajv');
const corpusBytes = readFileSync(new URL('./corpus.json', import.meta.url));
const corpus = JSON.parse(corpusBytes);
const pin = corpus.upstreamCommit;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const manifest = [];
const globals = {
	Date: class extends Date { constructor(...args) { super(...(args.length ? args : [corpus.now])); } },
	ApiError: class extends Error { constructor(meta) { super(meta.message); this.code = meta.code; this.id = meta.id; } },
};
function source(path) {
	const bytes = execFileSync('git', ['show', `${pin}:${path}`], { cwd: root });
	manifest.push({ path, sha256: hash(bytes), gitBlob: execFileSync('git', ['rev-parse', `${pin}:${path}`], { cwd: root, encoding: 'utf8' }).trim() });
	return ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
}
function compile(node, sf) {
	return vm.runInNewContext(ts.transpile(`(async function(${node.parameters.map(p => p.getText(sf)).join(',')})${node.body.getText(sf)})`, { target: ts.ScriptTarget.ES2022 }), globals);
}
const packSource = source('packages/backend/src/core/entities/AntennaEntityService.ts');
const pack = compile(packSource.statements.find(ts.isClassDeclaration).members.find(n => n.name?.getText(packSource) === 'pack'), packSource);
const endpoints = {};
const ajv = new Ajv({ useDefaults: true });
ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);
for (const operation of ['create', 'update', 'delete', 'show', 'list']) {
	const sf = source(`packages/backend/src/server/api/endpoints/antennas/${operation}.ts`);
	const variables = sf.statements.flatMap(n => ts.isVariableStatement(n) ? [...n.declarationList.declarations] : []);
	const expression = name => vm.runInNewContext(ts.transpile(`(${variables.find(n => n.name.getText(sf) === name).initializer.getText(sf)})`, { target: ts.ScriptTarget.ES2022 }));
	const ctor = sf.statements.find(ts.isClassDeclaration).members.find(ts.isConstructorDeclaration);
	const call = ctor.body.statements.find(n => ts.isExpressionStatement(n) && ts.isCallExpression(n.expression) && n.expression.expression.kind === ts.SyntaxKind.SuperKeyword).expression;
	endpoints[operation] = { handle: compile(call.arguments[2], sf), validate: ajv.compile(expression('paramDef')), meta: expression('meta') };
}
const observations = [];
for (const item of corpus.cases) {
	let rows = structuredClone(corpus.rows);
	const events = [];
	const fail = operation => { if (item.fail === operation) throw Error(`${operation} unavailable`); };
	const match = (row, where) => Object.entries(where).every(([key, value]) => row[key] === value);
	const repository = {
		async countBy(where) { return rows.filter(row => match(row, where)).length; },
		async findOneBy(where) { fail('find'); return structuredClone(rows.find(row => match(row, where)) ?? null); },
		async findOneByOrFail(where) { const row = await this.findOneBy(where); if (!row) throw Error('missing'); return row; },
		async findBy(where) { fail('find'); return structuredClone(rows.filter(row => match(row, where))); },
		async insertOne(row) {
			fail('insert');
			const saved = { localOnly: false, excludeBots: false, excludeNotesInSensitiveChannel: false, isActive: true, ...Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined)) };
			rows.push(saved); return saved;
		},
		async update(id, change) { fail('update'); rows = rows.map(row => row.id === id ? { ...row, ...Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined)) } : row); },
		async delete(id) { fail('delete'); rows = rows.filter(row => row.id !== id); },
	};
	const receiver = {
		antennasRepository: repository,
		userListsRepository: { async findOneBy(where) { return corpus.lists.find(row => match(row, where)) ?? null; } },
		roleService: { async getUserPolicies() { return { antennaLimit: item.limit ?? 5 }; } },
		idService: { gen: () => corpus.newId, parse: () => ({ date: new Date(corpus.now) }) },
		globalEventService: { publishInternalEvent(type, row) { events.push({ type, row }); } },
	};
	receiver.antennaEntityService = { pack: (...args) => pack.call(receiver, ...args) };
	const ep = endpoints[item.operation];
	globals.meta = ep.meta;
	const input = structuredClone(item.input);
	let result, error;
	try {
		if (!ep.validate(input)) error = { code: 'INVALID_PARAM' };
		else result = await ep.handle.call(receiver, input, { id: corpus.actorId });
	} catch (e) {
		assert.notEqual(e.name, 'ReferenceError');
		error = e.code ? { code: e.code, id: e.id } : { message: e.message };
	}
	observations.push({ id: item.id, result, error, rows, events });
}
const output = JSON.stringify({ upstreamCommit: pin, manifest, corpusSha256: hash(corpusBytes), doubles: 'Literal endpoint callbacks/paramDef/meta and packer; repository and role/event/ID collaborators replaced. Fixed clock and ID; insert defaults model synchronized Entity. No full upstream server or database.', cases: observations }, null, 2) + '\n';
const target = new URL('./observations.json', import.meta.url);
if (process.argv[2] === '--write') writeFileSync(target, output);
else { assert.equal(process.argv[2], '--check'); assert.equal(readFileSync(target, 'utf8'), output); }
console.log(`antenna source: ${observations.length} cases ${process.argv[2]}`);
