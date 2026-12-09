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
const globals = { In: ids => ids, ms: () => 3600000, ApiError: class extends Error {
	constructor(meta) { super(meta.message); this.code = meta.code; this.id = meta.id; }
} };
function source(path) {
	const bytes = execFileSync('git', ['show', `${corpus.upstreamCommit}:${path}`], { cwd: root });
	manifest.push({ path, sha256: hash(bytes), gitBlob: execFileSync('git', ['rev-parse', `${corpus.upstreamCommit}:${path}`], { cwd: root, encoding: 'utf8' }).trim() });
	return ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
}
function compile(node, sf) {
	return vm.runInNewContext(ts.transpile(`(async function(${node.parameters.map(p => p.getText(sf)).join(',')})${node.body.getText(sf)})`, { target: ts.ScriptTarget.ES2022 }), globals);
}
const packSource = source('packages/backend/src/core/entities/ChannelEntityService.ts');
const pack = compile(packSource.statements.find(ts.isClassDeclaration).members.find(n => n.name?.getText(packSource) === 'pack'), packSource);
const endpoints = {};
const ajv = new Ajv({ useDefaults: true });
ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);
for (const operation of ['create', 'update', 'show', 'favorite', 'unfavorite']) {
	const sf = source(`packages/backend/src/server/api/endpoints/channels/${operation}.ts`);
	const variables = sf.statements.flatMap(n => ts.isVariableStatement(n) ? [...n.declarationList.declarations] : []);
	const expression = name => vm.runInNewContext(ts.transpile(`(${variables.find(n => n.name.getText(sf) === name).initializer.getText(sf)})`, { target: ts.ScriptTarget.ES2022 }), globals);
	const ctor = sf.statements.find(ts.isClassDeclaration).members.find(ts.isConstructorDeclaration);
	const call = ctor.body.statements.find(n => ts.isExpressionStatement(n) && ts.isCallExpression(n.expression) && n.expression.expression.kind === ts.SyntaxKind.SuperKeyword).expression;
	endpoints[operation] = { handle: compile(call.arguments[2], sf), validate: ajv.compile(expression('paramDef')), meta: expression('meta') };
}
const cases = [];
for (const item of corpus.cases) {
	let rows = [{ ...structuredClone(corpus.row), lastNotedAt: new Date(corpus.row.lastNotedAt) }];
	let favorites = item.favorited ? [{ userId: 'alice', channelId: 'channel' }] : [];
	const fail = op => { if (item.fail === op) { throw Error(`${op} unavailable`); } };
	const files = [{ id: 'banner', userId: 'alice', url: 'https://files.test/banner' }, { id: 'otherbanner', userId: 'bob', url: 'https://files.test/other' }];
	const match = (row, where) => Object.entries(where).every(([key, value]) => row[key] === value);
	const channelsRepository = {
		async findOneBy(where) { return structuredClone(rows.find(row => match(row, where)) ?? null); },
		async findOneByOrFail(where) { const row = await this.findOneBy(where); if (!row) { throw Error('missing'); } return row; },
		async insertOne(row) {
			fail('insert'); const saved = { lastNotedAt: null, pinnedNoteIds: [], color: '#86b300', isArchived: false, notesCount: 0, usersCount: 0, ...row };
			rows.push(saved); return structuredClone(saved);
		},
		async update(id, change) { fail('update'); rows = rows.map(row => row.id === id ? { ...row, ...change } : row); },
	};
	const receiver = { channelsRepository,
		driveFilesRepository: { async findOneBy(where) { return files.find(row => match(row, where)) ?? null; }, async findOneByOrFail(where) { const row = await this.findOneBy(where); if (!row) { throw Error('missing file'); } return row; } },
		channelFavoritesRepository: {
			async exists({ where }) { return favorites.some(row => match(row, where)); },
			async insert(row) { if (favorites.some(item => item.userId === row.userId && item.channelId === row.channelId)) { throw Error('duplicate'); } favorites.push({ userId: row.userId, channelId: row.channelId }); },
			async delete(where) { favorites = favorites.filter(row => !match(row, where)); },
		},
		channelFollowingsRepository: { exists: async () => false }, channelMutingRepository: { exists: async () => false },
		notesRepository: { findBy: async () => [{ id: 'note1' }, { id: 'note2' }] },
		noteEntityService: { packMany: async notes => notes }, driveFileEntityService: { getPublicUrl: file => file.url },
		idService: { gen: () => corpus.newId, parse: () => ({ date: new Date(corpus.now) }) }, roleService: { isModerator: async () => !!item.moderator },
	};
	receiver.channelEntityService = { pack: (...args) => pack.call(receiver, ...args) };
	const ep = endpoints[item.operation]; globals.meta = ep.meta;
	const input = structuredClone(item.input); let result, error;
	try {
		if (!ep.validate(input)) { error = { code: 'INVALID_PARAM' }; }
		else { const actorId = 'actorId' in item ? item.actorId : corpus.actorId; result = await ep.handle.call(receiver, input, actorId === null ? null : { id: actorId }); }
	} catch (e) { assert.notEqual(e.name, 'ReferenceError'); error = e.code ? { code: e.code, id: e.id } : { message: e.message }; }
	cases.push({ id: item.id, result, error, rows, favorites });
}
const outputs = { 'observations.json': { upstreamCommit: corpus.upstreamCommit, corpusSha256: hash(corpusBytes), cases }, 'source-manifest.json': { upstreamCommit: corpus.upstreamCommit, files: manifest } };
for (const [path, content] of Object.entries(outputs)) {
	const bytes = JSON.stringify(content, null, 2) + '\n';
	if (process.argv.includes('--check')) { assert.equal(readFileSync(new URL(path, import.meta.url), 'utf8'), bytes, path); }
	else { writeFileSync(new URL(path, import.meta.url), bytes); }
}
