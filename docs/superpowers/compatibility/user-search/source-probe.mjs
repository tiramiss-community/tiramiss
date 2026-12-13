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
import { fixtureRows } from './fixtures.mjs';
import { migrateDatabase } from '../../../../packages/backend-next/built/platform/database/migrate.js';
import { createDataSource } from '../../../../packages/backend-next/built/platform/database/data-source.js';
import { MiFollowing, MiMuting, MiUser, MiUserProfile } from '../../../../packages/backend-upstream/built/exports/entities.js';

const require = createRequire(new URL('../../../../packages/backend-next/package.json', import.meta.url));
const ts = require('typescript');
const { Ajv } = require('ajv');
const { Brackets, DataSource, In } = require('typeorm');
const pin = '8e07cf085adf7009583d234a208e30436f020e26';
const root = new URL('../../../../', import.meta.url);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const manifest = [];
const now = Date.UTC(2030, 0, 1);

class ApiError extends Error {
	constructor(meta) {
		super(meta.message);
		Object.assign(this, meta);
	}
}

const evaluate = text => vm.runInNewContext(ts.transpile(text, { target: ts.ScriptTarget.ES2022 }), globals);
const globals = { ApiError, Brackets, In, Date: class extends Date { static now() { return now; } } };
function source(file) {
	const path = `packages/backend/src/${file}`;
	const bytes = execFileSync('git', ['show', `${pin}:${path}`], { cwd: root });
	manifest.push({ path, sha256: sha256(bytes) });
	return ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
}
function method(file, name) {
	const node = file.statements.find(ts.isClassDeclaration).members.find(member => member.name?.getText(file) === name);
	assert.ok(node, name);
	return node;
}
function functionBody(file, node, body = node.body.getText(file)) {
	const async = node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.AsyncKeyword);
	const parameters = node.parameters.map(parameter => parameter.name.getText(file)).join(',');
	return evaluate(`(${async ? 'async ' : ''}function(${parameters}) ${body})`);
}
function declaration(file, name) {
	const node = file.statements.filter(ts.isVariableStatement)
		.flatMap(statement => [...statement.declarationList.declarations])
		.find(node => node.name.getText(file) === name);
	return evaluate(`(${node.initializer.getText(file)})`);
}

for (const [file, name] of [
	['safe-for-sql', 'safeForSql'], ['normalize-for-search', 'normalizeForSearch'], ['sql-like-escape', 'sqlLikeEscape'],
]) {
	const parsed = source(`misc/${file}.ts`);
	globals[name] = functionBody(parsed, parsed.statements.find(ts.isFunctionDeclaration));
}
const searchSource = source('core/UserSearchService.ts');
globals.defaultActiveThreshold = functionBody(searchSource, searchSource.statements.find(ts.isFunctionDeclaration));
const searchMethods = Object.fromEntries(searchSource.statements.find(ts.isClassDeclaration).members
	.filter(ts.isMethodDeclaration).map(member => [member.name.getText(searchSource), functionBody(searchSource, member)]));
const packSource = source('core/entities/UserEntityService.ts');
const packMany = functionBody(packSource, method(packSource, 'packMany'));
const ajv = new Ajv({ useDefaults: true });
const validateLocalUsername = ajv.compile(declaration(source('models/User.ts'), 'localUsernameSchema'));

const callSource = source('server/api/ApiCallService.ts');
const call = method(callSource, 'call');
const cast = call.body.statements.findIndex(node => node.getText(callSource).startsWith('if ((ep.meta.requireFile'));
assert.ok(cast > 0);
const gate = functionBody(callSource, call, `{${call.body.statements.slice(0, cast).map(node => node.getText(callSource)).join('\n')}}`);
const sendError = functionBody(callSource, method(callSource, '#sendApiError'));
const send = functionBody(callSource, method(callSource, 'send'));
const roleSource = source('core/RoleService.ts');
globals.DEFAULT_POLICIES = declaration(roleSource, 'DEFAULT_POLICIES');
const getUserPolicies = functionBody(roleSource, method(roleSource, 'getUserPolicies'));

const endpoints = {};
for (const name of ['users/search', 'users/search-by-username-and-host', 'hashtags/users']) {
	const file = source(`server/api/endpoints/${name}.ts`);
	const ctor = file.statements.find(ts.isClassDeclaration).members.find(ts.isConstructorDeclaration);
	const callback = ctor.body.statements.find(node => ts.isExpressionStatement(node)
		&& ts.isCallExpression(node.expression) && node.expression.expression.kind === ts.SyntaxKind.SuperKeyword).expression.arguments[2];
	endpoints[name] = { meta: declaration(file, 'meta'), validate: ajv.compile(declaration(file, 'paramDef')), run: functionBody(file, callback) };
}

const corpusBytes = readFileSync(new URL('./corpus.json', import.meta.url));
const corpus = JSON.parse(corpusBytes);
const rows = fixtureRows(corpus, now);
const config = { host: '127.0.0.1', port: Number(process.env.BACKEND_NEXT_TEST_DB_PORT ?? 55432),
	username: 'postgres', password: 'foundation-test-only', database: 'backend_next_test' };
const admin = await new DataSource({ type: 'postgres', ...config }).initialize();
const database = `user_search_source_${randomUUID().replaceAll('-', '')}`;
const cases = [];
let connection;
try {
	await admin.query(`CREATE DATABASE "${database}"`);
	config.database = database;
	await migrateDatabase(config);
	connection = await createDataSource(config).initialize();
	const usersRepository = connection.getRepository(MiUser);
	const userProfilesRepository = connection.getRepository(MiUserProfile);
	const followingsRepository = connection.getRepository(MiFollowing);
	const mutingsRepository = connection.getRepository(MiMuting);
	await usersRepository.insert(rows.users);
	await userProfilesRepository.insert(rows.profiles);
	await followingsRepository.insert(rows.followings);
	await mutingsRepository.insert(rows.mutings);
	const before = await usersRepository.find({ order: { id: 'ASC' } });
	const userEntityService = {
		usersRepository, userProfilesRepository, packMany, validateLocalUsername,
		userMemosRepository: { findBy: async () => [] },
		userNotePiningsRepository: { createQueryBuilder: () => ({ where() { return this; }, innerJoinAndSelect() { return this; }, getMany: async () => [] }) },
		getRelations: async () => new Map(),
		pack: async (row, me, { schema }) => ({ id: row.id, ...(schema === 'UserDetailed' ? { detail: true } : { detail: false }) }),
	};
	const userSearchService = {
		...searchMethods, config: { hostname: 'example.test' }, usersRepository, userProfilesRepository,
		followingsRepository, mutingsRepository, userEntityService,
	};
	const gateService = {
		send,
		meta: { rootUserId: rows.users[20].id },
		roleService: {
			meta: { policies: {} },
			config: { maxFileSize: Infinity },
			getUserPolicies,
			getUserRoles: async userId => {
				if (![rows.users[18].id, rows.users[19].id, rows.users[20].id].includes(userId)) {
					return [];
				}
				return [{
					isAdministrator: userId === rows.users[19].id,
					policies: { canSearchUsers: { useDefault: false, priority: 10, value: false } },
				}];
			},
		},
	};
	for (const item of corpus.cases) {
		const endpoint = endpoints[item.endpoint];
		const me = item.viewer === null ? null : rows.users[item.viewer - 1];
		gateService.roleService.meta.policies = item.metaPolicies ?? {};
		let phase = 'gate';
		try {
			await gate.call(gateService, endpoint, me, null, item.input, null, {});
			phase = 'validation';
			const input = structuredClone(item.input);
			if (!endpoint.validate(input)) {
				cases.push({ id: item.id, error: { phase, status: 400, body: { code: 'INVALID_PARAM' } } });
				continue;
			}
			phase = 'query';
			const result = await endpoint.run.call({ usersRepository, userEntityService, userSearchService }, input, me);
			cases.push({ id: item.id, result: Array.from(result) });
		} catch (error) {
			assert.notEqual(error.name, 'ReferenceError');
			if (phase === 'gate') {
				const reply = { code(status) { this.status = status; }, send(body) { this.body = JSON.parse(JSON.stringify(body)); } };
				sendError.call(gateService, reply, error);
				cases.push({ id: item.id, error: { phase, status: reply.status, body: reply.body.error } });
			} else {
				assert.equal(phase, 'query');
				cases.push({ id: item.id, error: { phase, status: 500, body: { code: 'INTERNAL_ERROR' },
					cause: error.code ?? error.message } });
			}
		}
	}
	assert.deepEqual(await usersRepository.find({ order: { id: 'ASC' } }), before);
} finally {
	await connection?.destroy();
	await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
	await admin.destroy();
}

const output = JSON.stringify({ upstreamCommit: pin, manifest, corpusSha256: sha256(corpusBytes), cases }, null, 2) + '\n';
const target = new URL('./observations.json', import.meta.url);
if (process.argv[2] === '--write') {
	writeFileSync(target, output);
} else {
	assert.equal(process.argv[2], '--check');
	assert.equal(output, readFileSync(target, 'utf8'));
}
console.log(`User search fixed source PostgreSQL: ${cases.length} cases ${process.argv[2]}`);
