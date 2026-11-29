/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { migrateDatabase } from '../../../../packages/backend-next/built/platform/database/migrate.js';
import { createDataSource } from '../../../../packages/backend-next/built/platform/database/data-source.js';
const require = createRequire(new URL('../../../../packages/backend-next/package.json', import.meta.url));
const ts = require('typescript');
const { Ajv } = require('ajv');
const { Brackets, DataSource } = require('typeorm');
const { Redis } = require('ioredis');
const { MiReversiGame, MiUser } = await import('../../../../packages/backend-upstream/built/exports/entities.js');
const root = new URL('../../../../', import.meta.url);
const pin = '8e07cf085adf7009583d234a208e30436f020e26';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const manifest = [];
function source(path) {
	const bytes = execFileSync('git', ['show', `${pin}:${path}`], { cwd: root });
	manifest.push({ path, sha256: sha(bytes) });
	return ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
}
class ApiError extends Error {
	constructor(meta) { super(meta.message); this.code = meta.code; this.id = meta.id; }
}
const globals = { ApiError, Brackets, awaitAll: async object => Object.fromEntries(await Promise.all(Object.entries(object).map(async ([key, value]) => [key, await value]))) };
const evaluate = text => vm.runInNewContext(ts.transpile(text, { target: ts.ScriptTarget.ES2022 }), globals);
function method(sf, name) {
	const value = sf.statements.find(ts.isClassDeclaration).members.find(node => node.name?.getText(sf) === name);
	return evaluate(`(async function(${value.parameters.map(p => p.getText(sf)).join(',')}) ${value.body.getText(sf)})`);
}
const packSource = source('packages/backend/src/core/entities/ReversiGameEntityService.ts');
const assertBw = packSource.statements.find(ts.isFunctionDeclaration);
globals.assertBw = evaluate(`(${assertBw.getText(packSource)})`);
const idService = { parse: id => ({ date: new Date(parseInt(id.slice(0, 8), 36) + 946684800000) }), gen: date => Math.max(0, date - 946684800000).toString(36).padStart(8, '0') + '00000000' };
const userEntityService = {
	async pack(user) {
		if (typeof user === 'string') user = await connection.getRepository(MiUser).findOneByOrFail({ id: user });
		return { id: user.id, username: user.username, name: user.name };
	},
	async packMany(users) { return Promise.all(users.map(user => this.pack(user))); },
};
const packer = { idService, userEntityService };
for (const name of ['packLite', 'packLiteMany', 'packDetail', 'packDetailMany']) packer[name] = method(packSource, name);
const querySource = source('packages/backend/src/core/QueryService.ts');
const queryService = { idService, makePaginationQuery: method(querySource, 'makePaginationQuery') };
// makePaginationQuery is synchronous in the pinned source.
const pagination = querySource.statements.find(ts.isClassDeclaration).members.find(node => node.name?.getText(querySource) === 'makePaginationQuery');
queryService.makePaginationQuery = evaluate(`(function(${pagination.parameters.map(p => p.getText(querySource)).join(',')}) ${pagination.body.getText(querySource)})`);
const serviceSource = source('packages/backend/src/core/ReversiService.ts');
const service = {};
for (const name of ['get', 'checkCrc', 'cacheGame']) service[name] = method(serviceSource, name);
source('packages/backend/src/models/ReversiGame.ts');
const emojiSource = source('packages/backend/src/core/CustomEmojiService.ts');
const regex = emojiSource.statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : []).find(node => node.name.getText(emojiSource) === 'parseEmojiStrRegexp');
globals.parseEmojiStrRegexp = evaluate(regex.initializer.getText(emojiSource));
const customEmoji = { utilityService: { isSelfHost: host => host === 'example.test', toPunyNullable: host => host === null ? null : host.toLowerCase() }, emojisCache: { fetch: (_key, read) => read() } };
for (const name of ['normalizeHost', 'parseEmojiStr']) {
	const value = emojiSource.statements.find(ts.isClassDeclaration).members.find(node => node.name?.getText(emojiSource) === name);
	customEmoji[name] = evaluate(`(function(${value.parameters.map(p => p.getText(emojiSource)).join(',')}) ${value.body.getText(emojiSource)})`);
}
for (const name of ['populateEmoji', 'populateEmojis']) customEmoji[name] = method(emojiSource, name);
const endpoints = {};
for (const name of ['games', 'show-game', 'verify']) {
	const sf = source(`packages/backend/src/server/api/endpoints/reversi/${name}.ts`);
	const declarations = sf.statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : []);
	const meta = evaluate(`(${declarations.find(node => node.name.getText(sf) === 'meta').initializer.getText(sf)})`);
	const schema = evaluate(`(${declarations.find(node => node.name.getText(sf) === 'paramDef').initializer.getText(sf)})`);
	const ctor = sf.statements.find(ts.isClassDeclaration).members.find(ts.isConstructorDeclaration);
	const cb = ctor.body.statements.find(node => ts.isExpressionStatement(node) && ts.isCallExpression(node.expression) && node.expression.expression.kind === ts.SyntaxKind.SuperKeyword).expression.arguments[2];
	const run = evaluate(`((meta) => async function(${cb.parameters.map(p => p.getText(sf)).join(',')}) ${cb.body.getText(sf)})`)(meta);
	const ajv = new Ajv({ useDefaults: true }); ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);
	endpoints[name] = { run, validate: ajv.compile(schema), meta };
}
const corpusBytes = readFileSync(new URL('./corpus.json', import.meta.url));
const corpus = JSON.parse(corpusBytes);
const config = { host: '127.0.0.1', port: Number(process.env.BACKEND_NEXT_TEST_DB_PORT ?? 55432), username: 'postgres', password: 'foundation-test-only', database: 'backend_next_test' };
const admin = new DataSource({ type: 'postgres', ...config });
const name = `reversi_source_${randomUUID().replaceAll('-', '')}`;
const redis = new Redis({ host: '127.0.0.1', port: Number(process.env.BACKEND_NEXT_TEST_REDIS_PORT ?? 56379), keyPrefix: `${name}:` });
let connection;
const cases = [];
const emojiCases = [];
await admin.initialize(); await admin.query(`CREATE DATABASE "${name}"`);
try {
	config.database = name; await migrateDatabase(config); connection = createDataSource(config); await connection.initialize();
	const repository = connection.getRepository(MiReversiGame);
	await connection.getRepository(MiUser).insert(corpus.users.map(user => ({ ...user, lastActiveDate: new Date(user.lastActiveDate), updatedAt: new Date(user.updatedAt) })));
	await repository.insert(corpus.rows.map(game => ({ ...game, startedAt: game.startedAt && new Date(game.startedAt), endedAt: game.endedAt && new Date(game.endedAt) })));
	service.redisClient = redis; service.reversiGamesRepository = repository;
	const { MiEmoji } = await import('../../../../packages/backend-upstream/built/exports/entities.js');
	await connection.getRepository(MiEmoji).insert(corpus.emojiRows);
	customEmoji.emojisRepository = connection.getRepository(MiEmoji);
	emojiCases.push({ id: 'profile-explicit-host', result: await customEmoji.populateEmojis(corpus.emojiNames, 'remote.test') });
	const before = JSON.stringify(await repository.find({ order: { id: 'ASC' } }));
	for (const item of corpus.cases) {
		await redis.del(`reversi:game:cache:${corpus.rows[0].id}`);
		if (item.cache || item.cacheWithoutUsers) {
			const row = await repository.findOneOrFail({ where: { id: corpus.rows[0].id }, relations: { user1: true, user2: true } });
			row.crc32 = 'cached'; row.startedAt = new Date('2026-02-03T04:05:06.789Z');
			if (item.cacheWithoutUsers) { row.user1 = null; row.user2 = null; }
			else { row.user1.name = 'Cached Alice'; row.user1.lastActiveDate = new Date('2020-01-01'); }
			await redis.setex(`reversi:game:cache:${row.id}`, 3600, JSON.stringify(row));
		}
		const input = structuredClone(item.input);
		let result, error;
		try {
			if (!endpoints[item.endpoint].validate(input)) error = { code: 'INVALID_PARAM' };
			else result = await endpoints[item.endpoint].run.call({ reversiGamesRepository: repository, queryService, reversiGameEntityService: packer, reversiService: service }, input, item.actor ? { id: item.actor } : null);
		} catch (caught) {
			assert.notEqual(caught.name, 'ReferenceError');
			error = caught.code ? { code: caught.code, id: caught.id, message: caught.message } : { code: 'INTERNAL_ERROR', message: caught.message };
		}
		cases.push({ id: item.id, ...(error ? { error } : { result }) });
	}
	assert.equal(JSON.stringify(await repository.find({ order: { id: 'ASC' } })), before);
} finally {
	const keys = await redis.keys(`${name}:*`);
	// KEYS returns physical names; use an unprefixed connection for cleanup.
	if (keys.length) { const cleanup = redis.duplicate({ keyPrefix: '' }); await cleanup.del(...keys); await cleanup.quit(); }
	await redis.quit(); await connection?.destroy(); await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`); await admin.destroy();
}
const output = JSON.stringify({ upstreamCommit: pin, manifest, corpusSha256: sha(corpusBytes), method: 'Literal fixed-source endpoint callbacks and schemas, QueryService pagination, ReversiService get/checkCrc/cacheGame and game packers; real TypeORM/PostgreSQL/Redis; UserLite identity double; no whole Nest HTTP server. Additional literal CustomEmoji parsing/normalization/populate methods use real PG and explicit ASCII Utility/cache doubles.', cases, emojiCases }, null, '\t') + '\n';
if (process.argv[2] === '--write') writeFileSync(new URL('./observations.json', import.meta.url), output);
else { assert.equal(process.argv[2], '--check'); assert.equal(output, readFileSync(new URL('./observations.json', import.meta.url), 'utf8')); }
console.log(`Reversi fixed-source ${cases.length} cases: PASS`);
