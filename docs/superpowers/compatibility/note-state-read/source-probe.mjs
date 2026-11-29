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
const root = new URL('../../../../', import.meta.url);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: root });
const manifest = new Map();
function source(path) {
	const bytes = git('show', `${pin}:${path}`);
	manifest.set(path, { path, gitBlob: git('rev-parse', `${pin}:${path}`).toString().trim(), sha256: sha(bytes) });
	return ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
}
const context = { In: values => values, decodeCustomEmojiRegexp: /^:([\w+-]+)(?:@([\w.-]+))?:$/ };
const evaluate = text => vm.runInNewContext(ts.transpile(text, { target: ts.ScriptTarget.ES2022 }), context);
function method(path, name) {
	const sf = source(path);
	const member = sf.statements.find(ts.isClassDeclaration).members.find(n => n.name?.getText(sf) === name);
	assert(member?.body, name);
	return evaluate(`(${member.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) ? 'async ' : ''}function(${member.parameters.map(p => p.getText(sf)).join(',')}) ${member.body.getText(sf)})`);
}
const notePath = 'packages/backend/src/core/entities/NoteEntityService.ts';
const visibility = method(notePath, 'isVisibleForMe');
const fetchDiffs = method(notePath, 'fetchDiffs');
const reactionPath = 'packages/backend/src/core/ReactionService.ts';
const reactionSource = source(reactionPath);
const legacy = reactionSource.statements.flatMap(n => ts.isVariableStatement(n) ? [...n.declarationList.declarations] : []).find(n => n.name.getText(reactionSource) === 'legacies');
context.legacies = evaluate(`(${legacy.initializer.getText(reactionSource)})`);
const reactionService = {};
for (const name of ['decodeReaction', 'convertLegacyReaction', 'convertLegacyReactions']) {
	reactionService[name] = method(reactionPath, name).bind(reactionService);
}
const bufferPath = 'packages/backend/src/core/ReactionsBufferingService.ts';
const merge = method(bufferPath, 'mergeReactions');
const getMany = method(bufferPath, 'getMany');
context.REDIS_DELTA_PREFIX = 'reactionsBufferDeltas';
context.REDIS_PAIR_PREFIX = 'reactionsBufferPairs';
const handlers = {};
const ajv = new Ajv();
ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);
const access = {};
for (const operation of ['state', 'show-partial-bulk']) {
	const sf = source(`packages/backend/src/server/api/endpoints/notes/${operation}.ts`);
	const vars = sf.statements.flatMap(n => ts.isVariableStatement(n) ? [...n.declarationList.declarations] : []);
	const meta = evaluate(`(${vars.find(n => n.name.getText(sf) === 'meta').initializer.getText(sf)})`);
	const param = evaluate(`(${vars.find(n => n.name.getText(sf) === 'paramDef').initializer.getText(sf)})`);
	const ctor = sf.statements.find(ts.isClassDeclaration).members.find(ts.isConstructorDeclaration);
	const callback = ctor.body.statements.find(n => ts.isExpressionStatement(n) && ts.isCallExpression(n.expression) && n.expression.expression.kind === ts.SyntaxKind.SuperKeyword).expression.arguments[2];
	handlers[operation] = { fn: evaluate(`(async function(${callback.parameters.map(p => p.getText(sf)).join(',')}) ${callback.body.getText(sf)})`), validate: ajv.compile(param) };
	access[operation] = { requireCredential: meta.requireCredential, kind: meta.kind ?? null };
}
const corpusBytes = readFileSync(new URL('./corpus.json', import.meta.url));
const corpus = JSON.parse(corpusBytes);
const cases = [];
for (const item of corpus.cases) {
	const note = item.note === null ? null : { id: 'targetnote', threadId: null, userId: 'author', userHost: null, visibility: 'public', visibleUserIds: [], mentions: [], replyUserId: null, reactions: {}, reactionAndUserPairCache: [], ...item.note };
	const userId = 'viewer' in item ? item.viewer : 'viewer';
	const services = {
		meta: { ugcVisibilityForVisitor: item.ugc ?? 'public', enableReactionsBuffering: item.buffering ?? false },
		notesRepository: {
			async findOneByOrFail() { if (!note || item.fail === 'note') throw Error('note missing'); return note; },
			async find({ where }) { if (item.fail === 'note') throw Error('note unavailable'); return note && where.id.includes(note.id) ? [note] : []; },
		},
		noteFavoritesRepository: { count: async ({ where }) => (item.favorites ?? []).filter(row => Object.entries(where).every(([key, value]) => row[key] === value)).length },
		noteThreadMutingsRepository: { count: async ({ where }) => (item.mutings ?? []).filter(row => Object.entries(where).every(([key, value]) => row[key] === value)).length },
		followingsRepository: { count: async () => item.following ? 1 : 0 },
		usersRepository: { findOneByOrFail: async ({ id }) => ({ host: id === 'remote' ? 'remote.test' : null }) },
		reactionService,
		reactionsBufferingService: { mergeReactions: merge, getMany: ids => getMany.call({ redisForReactions: { pipeline() { const output = []; return { hgetall(key) { output.push(item.fail === 'buffer' ? [Error('wrong-type'), null] : [null, key.endsWith(':targetnote') ? Object.fromEntries(Object.entries(item.deltas ?? {}).map(([name, count]) => [name, String(count)])) : {}]); return this; }, zrange() { output.push([null, []]); return this; }, exec: async () => output }; } } }, ids) },
		customEmojiService: { populateEmojis: async names => Object.fromEntries(names.filter(name => item.emoji && name === 'wave@emoji.test').map(name => [name, 'https://emoji.test/wave.png'])) },
	};
	services.isVisibleForMe = visibility.bind(services);
	services.noteEntityService = { fetchDiffs: fetchDiffs.bind(services) };
	const handler = handlers[item.operation];
	const input = item.input ?? (item.operation === 'state' ? { noteId: 'targetnote' } : { noteIds: ['targetnote'] });
	let result;
	try {
		if (access[item.operation].requireCredential && userId === null) result = { status: 401, error: 'CREDENTIAL_REQUIRED' };
		else if (!handler.validate(input)) result = { status: 400, error: 'INVALID_PARAM' };
		else result = { status: 200, result: await handler.fn.call(services, input, userId === null ? null : { id: userId }) };
	} catch (error) {
		assert.notEqual(error.name, 'ReferenceError');
		result = { status: 500, error: 'INTERNAL_ERROR' };
	}
	cases.push({ id: item.id, ...result });
}
const output = JSON.stringify({ upstreamCommit: pin, manifest: [...manifest.values()], corpusSha256: sha(corpusBytes), doubles: corpus.doubles, access, cases }, null, 2) + '\n';
const target = new URL('./observations.json', import.meta.url);
if (process.argv[2] === '--write') writeFileSync(target, output);
else { assert.equal(process.argv[2], '--check'); assert.equal(readFileSync(target, 'utf8'), output); }
console.log(`note-state-read pinned source: ${cases.length} cases ${process.argv[2]}`);
