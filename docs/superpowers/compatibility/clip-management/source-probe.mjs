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
	setTimeout: () => 1, clearTimeout: () => { },
	awaitAll: async (value) => Object.fromEntries(await Promise.all(Object.entries(value).map(async ([k, v]) => [k, await v]))),
	Date: class extends Date {
		constructor(...args) {
			super(...(args.length ? args : [corpus.now]));
		}
	},
	ApiError: class extends Error {
		constructor(meta) {
			super(meta.message);
			this.code = meta.code;
			this.id = meta.id;
		}
	},
};
function source(path) {
	const bytes = execFileSync('git', ['show', `${pin}:${path}`], { cwd: root });
	manifest.push({ path, sha256: hash(bytes), gitBlob: execFileSync('git', ['rev-parse', `${pin}:${path}`], { cwd: root, encoding: 'utf8' }).trim() });
	return ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
}
function compile(node, sf) {
	return vm.runInNewContext(ts.transpile(`(async function(${node.parameters.map(p => p.getText(sf)).join(',')})${node.body.getText(sf)})`, { target: ts.ScriptTarget.ES2022 }), globals);
}
const serviceSource = source('packages/backend/src/core/ClipService.ts');
const serviceClass = serviceSource.statements.find(ts.isClassDeclaration);
const serviceMethods = Object.fromEntries(serviceClass.members.filter(n => ['create', 'update', 'delete', 'publishUpdated', 'flushUpdated'].includes(n.name?.getText(serviceSource))).map(n => [n.name.getText(serviceSource), vm.runInNewContext(ts.transpile(`(function(${n.parameters.map(p => p.getText(serviceSource)).join(',')})${n.body.getText(serviceSource)})`.replace('(function(', n.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) ? '(async function(' : '(function('), { target: ts.ScriptTarget.ES2022 }), globals)]));
globals.ClipService = { NoSuchClipError: class extends Error {
	}, TooManyClipsError: class extends Error {
	}, UPDATED_THROTTLE_MS: 3000 };
const packSource = source('packages/backend/src/core/entities/ClipEntityService.ts');
const pack = compile(packSource.statements.find(ts.isClassDeclaration).members.find(n => n.name?.getText(packSource) === 'pack'), packSource);
const endpoints = {};
const ajv = new Ajv({ useDefaults: true });
ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);
for (const operation of ['create', 'update', 'delete', 'show']) {
	const sf = source(`packages/backend/src/server/api/endpoints/clips/${operation}.ts`);
	const variables = sf.statements.flatMap(n => ts.isVariableStatement(n) ? [...n.declarationList.declarations] : []);
	const expression = name => vm.runInNewContext(ts.transpile(`(${variables.find(n => n.name.getText(sf) === name).initializer.getText(sf)})`, { target: ts.ScriptTarget.ES2022 }));
	const ctor = sf.statements.find(ts.isClassDeclaration).members.find(ts.isConstructorDeclaration);
	const call = ctor.body.statements.find(n => ts.isExpressionStatement(n) && ts.isCallExpression(n.expression) && n.expression.expression.kind === ts.SyntaxKind.SuperKeyword).expression;
	endpoints[operation] = { handle: compile(call.arguments[2], sf), validate: ajv.compile(expression('paramDef')), meta: expression('meta') };
}
const observations = [];
for (const item of corpus.cases) {
	let rows = structuredClone(corpus.rows).map(row => ({ ...row, lastClippedAt: row.lastClippedAt ? new Date(row.lastClippedAt) : null }));
	const events = [];
	const fail = operation => {
		if (item.fail === operation) {
			throw Error(`${operation} unavailable`);
		}
	};
	const match = (row, where) => Object.entries(where).every(([key, value]) => row[key] === value);
	const repository = {
		async countBy(where) {
			return rows.filter(row => match(row, where)).length;
		},
		async findOneBy(where) {
			fail('find');
			return structuredClone(rows.find(row => match(row, where)) ?? null);
		},
		async findOneByOrFail(where) {
			const row = await this.findOneBy(where);
			if (!row) {
				throw Error('missing');
			}
			return row;
		},
		async findBy(where) {
			fail('find');
			return structuredClone(rows.filter(row => match(row, where)));
		},
		async insertOne(row) {
			fail('insert');
			const saved = { lastClippedAt: null, ...Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined)) };
			rows.push(saved);
			return saved;
		},
		async update(id, change) {
			fail('update');
			rows = rows.map(row => row.id === id ? { ...row, ...Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined)) } : row);
		},
		async delete(id) {
			fail('delete');
			rows = rows.filter(row => row.id !== id);
		},
	};
	const receiver = {
		...serviceMethods, pendingUpdated: new Map(), clipsRepository: repository,
		clipFavoritesRepository: { countBy: async ({ clipId }) => clipId === corpus.newId ? 0 : 2, exists: async ({ where }) => where.clipId !== corpus.newId && where.userId === 'bob' },
		clipNotesRepository: { countBy: async ({ clipId }) => clipId === corpus.newId ? 0 : 3 },
		userEntityService: { pack: async (id) => ({ id }) },
		roleService: { async getUserPolicies() {
				return { clipLimit: item.limit ?? 5 };
			} },
		idService: { gen: () => corpus.newId, parse: () => ({ date: new Date(corpus.now) }) },
		globalEventService: { publishClipStream(id, type) {
				events.push({ id, type });
			} },
	};
	receiver.clipService = receiver;
	receiver.clipEntityService = { pack: (...args) => pack.call(receiver, ...args) };
	const ep = endpoints[item.operation];
	globals.meta = ep.meta;
	const input = structuredClone(item.input);
	let result, error;
	try {
		if (!ep.validate(input)) {
			error = { code: 'INVALID_PARAM' };
		}
		else {
			const actorId = 'actorId' in item ? item.actorId : corpus.actorId;
			result = await ep.handle.call(receiver, input, actorId === null ? null : { id: actorId });
		}
	}
	catch (e) {
		assert.notEqual(e.name, 'ReferenceError');
		error = e.code ? { code: e.code, id: e.id } : { message: e.message };
	}
	observations.push({ id: item.id, result, error, rows, events });
}
const timers = [];
for (const item of corpus.timers) {
	let clock = 0;
	let sequence = 0;
	const scheduled = new Map();
	const events = [];
	globals.setTimeout = (callback, delay) => {
		const id = ++sequence;
		scheduled.set(id, { callback, at: clock + delay });
		return id;
	};
	globals.clearTimeout = id => scheduled.delete(id);
	const receiver = { ...serviceMethods, pendingUpdated: new Map(), globalEventService: { publishClipStream(id, type) {
				events.push({ id, type, at: clock });
			} }, clipsRepository: { async findOneBy({ id }) {
				return { id };
			}, async delete() { } } };
	for (const step of item.steps) {
		if ('update' in step) {
			receiver.publishUpdated(step.update);
		}
		else if ('delete' in step) {
			await receiver.delete({ id: 'alice' }, step.delete);
		}
		else {
			const target = clock + step.advance;
			for (;;) {
				const entry = [...scheduled].sort(([, a], [, b]) => a.at - b.at).find(([, value]) => value.at <= target);
				if (!entry) {
					break;
				}
				clock = entry[1].at;
				scheduled.delete(entry[0]);
				entry[1].callback();
			}
			clock = target;
		}
	}
	timers.push({ id: item.id, events });
}
const output = JSON.stringify({ upstreamCommit: pin, manifest, corpusSha256: hash(corpusBytes), doubles: 'Literal ClipService create/update/delete/timer methods, endpoint callbacks/paramDef/meta and packer; repository, UserLite, role/event/ID collaborators replaced. Timers are captured; timer behavior is checked separately with fake clock. Fixed clock and ID; insert defaults model synchronized Entity. No full upstream server or database.', cases: observations, timers }, null, 2) + '\n';
const target = new URL('./observations.json', import.meta.url);
if (process.argv[2] === '--write') {
	writeFileSync(target, output);
}
else {
	assert.equal(process.argv[2], '--check');
	assert.equal(readFileSync(target, 'utf8'), output);
}
console.log(`clip source: ${observations.length} cases ${process.argv[2]}`);
