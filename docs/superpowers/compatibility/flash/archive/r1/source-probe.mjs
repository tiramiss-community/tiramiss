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
const manifest = [];
function source(path) {
	const bytes = execFileSync('git', ['show', `${pin}:${path}`], { cwd: root });
	manifest.push({ path, sha256: sha(bytes) });
	return ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
}
const corpusBytes = readFileSync(new URL('./corpus.json', import.meta.url));
const corpus = JSON.parse(corpusBytes);
class Clock extends Date { constructor(value = corpus.time) { super(value); } }
class ApiError extends Error { constructor(meta) { super(meta.message); this.code = meta.code; this.id = meta.id; } }
const evaluate = (text, globals = {}) => vm.runInNewContext(ts.transpile(text, { target: ts.ScriptTarget.ES2022 }), { Date: Clock, ApiError, ...globals });
const endpoints = {};
for (const operation of ['create', 'update', 'delete', 'show']) {
	const sf = source(`packages/backend/src/server/api/endpoints/flash/${operation}.ts`);
	const variables = sf.statements.flatMap(n => ts.isVariableStatement(n) ? [...n.declarationList.declarations] : []);
	const meta = evaluate(`(${variables.find(n => n.name.getText(sf) === 'meta').initializer.getText(sf)})`, { ms: () => 3600000 });
	const paramDef = evaluate(`(${variables.find(n => n.name.getText(sf) === 'paramDef').initializer.getText(sf)})`);
	const ctor = sf.statements.find(ts.isClassDeclaration).members.find(ts.isConstructorDeclaration);
	const callback = ctor.body.statements.find(n => ts.isExpressionStatement(n) && ts.isCallExpression(n.expression) && n.expression.expression.kind === ts.SyntaxKind.SuperKeyword).expression.arguments[2];
	const run = evaluate(`(async function(${callback.parameters.map(p => p.getText(sf)).join(',')}) ${callback.body.getText(sf)})`, { meta, paramDef });
	const ajv = new Ajv({ useDefaults: true });
	ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);
	endpoints[operation] = { meta, run, validate: ajv.compile(paramDef) };
}
const sf = source('packages/backend/src/core/entities/FlashEntityService.ts');
const method = sf.statements.find(ts.isClassDeclaration).members.find(n => n.name?.getText(sf) === 'pack');
const pack = evaluate(`(async function(${method.parameters.map(p => p.getText(sf)).join(',')}) ${method.body.getText(sf)})`);
source('packages/backend/src/models/Flash.ts');
source('packages/backend/src/models/FlashLike.ts');
const auditSource = source('packages/backend/src/core/ModerationLogService.ts');
const auditMethod = auditSource.statements.find(ts.isClassDeclaration).members.find(n => n.name?.getText(auditSource) === 'log');
const auditLog = evaluate(`(async function(${auditMethod.parameters.map(p => p.getText(auditSource)).join(',')}) ${auditMethod.body.getText(auditSource)})`);
const emojiSource = source('packages/backend/src/core/CustomEmojiService.ts');
const emojiClass = emojiSource.statements.find(ts.isClassDeclaration);
const regexDeclaration = emojiSource.statements.flatMap(n => ts.isVariableStatement(n) ? [...n.declarationList.declarations] : []).find(n => n.name.getText(emojiSource) === 'parseEmojiStrRegexp');
const emojiService = {
	utilityService: { isSelfHost: host => host == null || host.toLowerCase() === 'example.test', toPunyNullable: host => host == null ? null : host.toLowerCase() },
	emojisRepository: { findOneBy: async where => corpus.emojiRows.find(row => row.name === where.name && row.host === where.host) ?? null },
	emojisCache: { fetch: async (_key, query) => query() },
};
for (const name of ['normalizeHost', 'parseEmojiStr', 'populateEmoji', 'populateEmojis']) {
	const method = emojiClass.members.find(n => n.name?.getText(emojiSource) === name);
	emojiService[name] = evaluate(`(${name.startsWith('populate') ? 'async ' : ''}function(${method.parameters.map(p => p.getText(emojiSource)).join(',')}) ${method.body.getText(emojiSource)})`, { parseEmojiStrRegexp: evaluate(regexDeclaration.initializer.getText(emojiSource)) });
}
const emojiCases = [];
for (const item of corpus.emojiCases) {
	emojiCases.push({ id: item.id, emojis: await emojiService.populateEmojis(item.names, item.host) });
}
const cases = [];
for (const item of corpus.cases) {
	let rows = [{ ...corpus.row, updatedAt: new Date(corpus.row.updatedAt) }];
	const audits = [], pending = [];
	const fail = name => { if (item.fail === name) throw Error(`${name} unavailable`); };
	const repository = {
		async findOneBy({ id }) { fail('find'); return rows.find(row => row.id === id) ?? null; },
		async insertOne(row) { fail('insert'); const saved = { likedCount: 0, ...row }; rows.push(saved); return saved; },
		async update(id, change) { fail('update'); rows = rows.map(row => row.id === id ? { ...row, ...change } : row); },
		async delete(id) { fail('delete'); rows = rows.filter(row => row.id !== id); },
	};
	const packer = { flashsRepository: repository, flashLikesRepository: { async exists() { fail('like'); return item.liked ?? false; } }, userEntityService: { async pack(user, viewer) { fail('user'); return { id: user, viewerId: viewer?.id ?? null }; } }, idService: { parse: () => ({ date: new Date(corpus.createdAt) }) } };
	let result, error;
	const endpoint = endpoints[item.operation];
	try {
		const params = structuredClone(item.input);
		if (!endpoint.validate(params)) { error = { code: 'INVALID_PARAM' }; }
		else result = await endpoint.run.call({
			flashsRepository: repository, flashEntityService: { pack: (...args) => pack.call(packer, ...args) },
			idService: { gen: () => corpus.newId }, roleService: { isModerator: async me => me.id === 'moderator' },
			usersRepository: { async findOneByOrFail() { fail('owner'); return { username: 'alice' }; } },
			moderationLogService: { log(actor, type, info) { const task = auditLog.call({ idService: { gen: () => 'auditid' }, moderationLogsRepository: { async insert(row) { fail('audit'); audits.push({ actorId: row.userId, type: row.type, info: row.info }); } } }, actor, type, info).catch(() => {}); pending.push(task); } },
		}, params, item.actor === null ? null : { id: item.actor ?? 'alice' });
	} catch (caught) {
		assert.notEqual(caught.name, 'ReferenceError');
		error = caught.code ? { code: caught.code, id: caught.id } : { message: caught.message };
	}
	await Promise.all(pending);
	cases.push({ id: item.id, ...(error ? { error } : {}), ...(result !== undefined ? { result } : {}), rows, audits });
}
const output = JSON.stringify({ upstreamCommit: pin, manifest, corpusSha256: sha(corpusBytes), doubles: ['Repository in memory (not PostgreSQL)', 'UserLite stub records viewer identity', 'Role moderator stub', 'fixed IdService and Date', 'non-waiting audit promise captured', 'ASCII UtilityService and emoji cache/query doubles'], access: Object.fromEntries(Object.entries(endpoints).map(([key, value]) => [key, value.meta])), cases, emojiCases }, null, 2) + '\n';
const target = new URL('./observations.json', import.meta.url);
if (process.argv[2] === '--write') writeFileSync(target, output);
else { assert.equal(process.argv[2], '--check'); assert.equal(readFileSync(target, 'utf8'), output); }
console.log(`flash fixed source: ${cases.length} cases ${process.argv[2]}`);
