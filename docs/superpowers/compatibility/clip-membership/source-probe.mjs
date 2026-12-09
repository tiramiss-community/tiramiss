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
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const manifest = [];
class QueryFailedError extends Error {
	constructor(code, detail = '') {
		super('insert rejected');
		this.driverError = { code, detail };
	}
}
const globals = {
	QueryFailedError, isDuplicateKeyValueError: e => e.driverError.code === '23505',
	ms: () => 3600000,
	Date: class extends Date {
		constructor(...args) {
			super(...(args.length ? args : [corpus.now]));
		}
	},
	ClipService: Object.fromEntries(['NoSuchClipError', 'NoSuchNoteError', 'AlreadyAddedError', 'TooManyClipNotesError'].map(key => [key, class extends Error {}])),
	ApiError: class extends Error {
		constructor(meta) {
			super(meta.message);
			this.code = meta.code;
			this.id = meta.id;
		}
	},
};
function source(path) {
	const bytes = execFileSync('git', ['show', `${corpus.upstreamCommit}:${path}`], { cwd: root });
	manifest.push({ path, sha256: hash(bytes), gitBlob: execFileSync('git', ['rev-parse', `${corpus.upstreamCommit}:${path}`], { cwd: root, encoding: 'utf8' }).trim() });
	return ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
}
function compile(node, sf) {
	return vm.runInNewContext(ts.transpile(`(async function(${node.parameters.map(p => p.getText(sf)).join(',')})${node.body.getText(sf)})`, { target: ts.ScriptTarget.ES2022 }), globals);
}
const sf = source('packages/backend/src/core/ClipService.ts');
const cls = sf.statements.find(ts.isClassDeclaration);
const methods = Object.fromEntries(cls.members.filter(n => ['addNote', 'removeNote'].includes(n.name?.getText(sf))).map(n => [n.name.getText(sf), compile(n, sf)]));
const endpoints = {};
const ajv = new Ajv({ useDefaults: true });
ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);
for (const operation of ['add-note', 'remove-note', 'favorite', 'unfavorite']) {
	const ep = source(`packages/backend/src/server/api/endpoints/clips/${operation}.ts`);
	const variables = ep.statements.flatMap(n => ts.isVariableStatement(n) ? [...n.declarationList.declarations] : []);
	const expression = name => vm.runInNewContext(ts.transpile(`(${variables.find(n => n.name.getText(ep) === name).initializer.getText(ep)})`, { target: ts.ScriptTarget.ES2022 }), globals);
	const ctor = ep.statements.find(ts.isClassDeclaration).members.find(ts.isConstructorDeclaration);
	const call = ctor.body.statements.find(n => ts.isExpressionStatement(n) && ts.isCallExpression(n.expression) && n.expression.expression.kind === ts.SyntaxKind.SuperKeyword).expression;
	endpoints[operation] = { handle: compile(call.arguments[2], ep), validate: ajv.compile(expression('paramDef')), meta: expression('meta') };
}
const cases = [];
for (const item of corpus.cases) {
	const memberships = item.membership ? [{ id: 'existing', clipId: item.input.clipId, noteId: item.input.noteId }] : [];
	const favorites = item.favorite ? [{ id: 'existing', clipId: item.input.clipId, userId: corpus.actorId }] : [];
	const effects = [], events = [], failures = [];
	const match = (row, where) => Object.entries(where).every(([key, value]) => row[key] === value);
	const fail = operation => {
		if (item.fail === operation) {
			throw Error(`${operation} unavailable`);
		}
	};
	const detached = (name, body) => {
		effects.push(name);
		const task = (async () => {
			fail(name);
			body();
		})();
		task.catch(error => failures.push(error.message));
		return task;
	};
	let lastClippedAt = null, clippedCount = item.membership ? 1 : 0;
	const receiver = {
		...methods,
		clipsRepository: {
			async findOneBy(where) { return corpus.rows.find(row => match(row, where)) ?? null; },
			update() { return detached('touch', () => { lastClippedAt = new Date(corpus.now).toISOString(); }); },
		},
		clipNotesRepository: {
			async countBy(where) { return memberships.filter(row => match(row, where)).length; },
			async insert(row) {
				fail('insertMembership');
				if (memberships.some(value => value.clipId === row.clipId && value.noteId === row.noteId)) { throw new QueryFailedError('23505'); }
				if (!['note', 'hidden'].includes(row.noteId)) { throw new QueryFailedError('23503', 'is not present in table "note".'); }
				memberships.push(row);
			},
			async delete(where) {
				fail('removeMembership');
				const index = memberships.findIndex(row => match(row, where));
				if (index < 0) { return { affected: 0 }; }
				memberships.splice(index, 1); return { affected: 1 };
			},
		},
		clipFavoritesRepository: {
			async exists({ where }) { return favorites.some(row => match(row, where)); },
			async findOneBy(where) { return favorites.find(row => match(row, where)) ?? null; },
			async insert(row) { fail('insertFavorite'); favorites.push(row); },
			async delete(id) { fail('removeFavorite'); favorites.splice(favorites.findIndex(row => row.id === id), 1); },
		},
		notesRepository: {
			increment() { return detached('increment', () => { clippedCount++; }); },
			decrement() { return detached('decrement', () => { clippedCount--; }); },
		},
		roleService: { async getUserPolicies() { return { noteEachClipsLimit: item.limit ?? 5 }; } },
		idService: { gen: () => 'generated' },
		publishUpdated(id) { events.push(id); },
	};
	receiver.clipService = receiver;
	const endpoint = endpoints[item.operation];
	globals.meta = endpoint.meta;
	let error;
	try {
		const input = structuredClone(item.input);
		if (!endpoint.validate(input)) { error = { code: 'INVALID_PARAM' }; }
		else { await endpoint.handle.call(receiver, input, { id: corpus.actorId }); }
	} catch (e) {
		assert.notEqual(e.name, 'ReferenceError');
		error = e.code ? { code: e.code, id: e.id } : { message: e.message };
	}
	await Promise.resolve();
	cases.push({ id: item.id, error, memberships, favorites, effects, events, lastClippedAt, clippedCount, failures });
}
const output = JSON.stringify({ upstreamCommit: corpus.upstreamCommit, manifest, corpusSha256: hash(corpusBytes), doubles: 'Literal add/remove service and four endpoint callbacks/meta/schema; repository, role, ID, clock and publication doubles. Detached rejections observed by harness, without changing source awaiting. No upstream full HTTP/PG.', meta: Object.fromEntries(Object.entries(endpoints).map(([key, value]) => [key, value.meta])), cases }, null, 2) + '\n';
const target = new URL('./observations.json', import.meta.url);
if (process.argv[2] === '--write') { writeFileSync(target, output); }
else { assert.equal(process.argv[2], '--check'); assert.equal(readFileSync(target, 'utf8'), output); }
console.log(`clip membership source: ${cases.length} cases ${process.argv[2]}`);
