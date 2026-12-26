/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import ts from 'typescript';
import { expect, test } from 'vitest';
import { createProgram, lint } from './lint.js';

const reported: Record<string, [string, string[]]> = {
	'dot access': ['db.query(\'\');', ['query']],
	'chained access': ['db.getRepository(MiUser).createQueryBuilder();', ['getRepository', 'createQueryBuilder']],
	'optional access': ['maybe?.query(\'\');', ['query']],
	'bracket access': ['db[\'query\'](\'\');', ['query']],
	'bracket access with a template': ['db[`query`](\'\');', ['query']],
	'bracket access with a constant': ['const key = \'query\' as const; db[key](\'\');', ['query']],
	'method taken as a value': ['const run = db.query;', ['query']],
	'property': ['const { length } = db.subscribers;', ['subscribers']],
	'member of manager': ['db.manager.query(\'\');', ['query']],
	'manager of a repository': ['function f(repository: Repository<MiUser>) { return repository.manager; }', ['manager']],
	'destructuring declaration': ['const { query, driver: d } = db;', ['query', 'driver']],
	'destructuring parameter': ['function f({ query }: DatabaseSource) { return query; }', ['query']],
	'nested destructuring': ['const { manager: { query } } = db;', ['query']],
	'destructuring assignment': ['let query: unknown; ({ query } = db);', ['query']],
	'destructuring assignment with a quoted key': ['let q: unknown; ({ \'query\': q } = db);', ['query']],
	'nested destructuring assignment': ['let query: unknown; ({ manager: { query } } = db);', ['query']],
	'destructuring assignment in an array': ['let query: unknown; [{ query }] = [db];', ['query']],
	'destructuring assignment in a loop': ['let query: unknown; for ({ query } of [db]) {}', ['query']],
	'destructuring assignment in a loop over a Set': ['let query: unknown; for ({ query } of new Set([db])) {}', ['query']],
	'destructuring assignment in a loop over a Map': ['let query: unknown; for ([, { query }] of new Map([[\'a\', db]])) {}', ['query']],
	'destructuring assignment in a loop over a generator': ['function* sources() { yield db; } let query: unknown; for ({ query } of sources()) {}', ['query']],
	'destructuring assignment in an awaited loop': ['let query: unknown; async function f() { for await ({ query } of [Promise.resolve(db)]) {} }', ['query']],
	'destructuring assignment with a default': ['let query: unknown; ({ source: { query } = db } = {} as { source?: DatabaseSource });', ['query']],
	'destructuring assignment through an index signature': ['let query: unknown; ({ any: { query } } = {} as Record<string, DatabaseSource>);', ['query']],
	'destructuring assignment with a dynamic key': ['function f(sources: Record<string, DatabaseSource>, key: string) { let query: unknown; ({ [key]: { query } } = sources); return query; }', ['query']],
	'bracket access with a type parameter': ['function f<K extends \'query\'>(key: K) { return db[key]; }', ['query']],
	'bracket access with an assertion': ['db[\'query\' as const](\'\');', ['query']],
	'picked type': ['function f(source: Pick<DatabaseSource, \'query\'>) { return source.query(\'\'); }', ['query']],
	'type parameter': ['function f<T extends DatabaseSource>(source: T) { return source.query(\'\'); }', ['query']],
	'Redis command': ['redis.get(\'key\');', ['get']],
	'Redis pipeline': ['redis.pipeline().del(\'key\').exec();', ['pipeline', 'del', 'exec']],
	'Redis options object': ['const host = redis.options.host;', ['options']],
};
const passed: Record<string, string> = {
	'passing the connection': 'function f(source: DatabaseSource) {} f(db);',
	'manager of the source': 'const { manager } = db; const other = db.manager; let third: unknown; ({ manager: third } = db);',
	'Entity columns': 'function f(user: MiUser) { const { username } = user; return user.id + username; }',
	'Redis settings': 'function f(options: RedisOptions) { const { host } = options; return [host, options.keyPrefix, options.tls]; }',
	'destructuring assignment of other values': 'let size: unknown; let length: unknown; for ({ size } of [new Set()]) {} ({ a: { length } } = JSON.parse(\'\'));',
	'destructuring assignment of a dictionary with a dynamic key': 'function f(entries: Record<string, { host: string }>, key: string) { let host: string; ({ [key]: { host } } = entries); return host; }',
	'a member declared elsewhere': 'const port = { query() {}, get() {} }; port.query(); port.get();',
};
const unreadable = 'let query: unknown; [...{ 0: { query } }] = [db];';
// TypeScript rejects this, but the values are always strings, so it is not a connection check that should fail.
const propertyNames = 'let length: unknown; for ({ length } in { a: 1 }) {}';
const header = `
import type { Repository } from 'typeorm';
import type { RedisOptions } from 'ioredis';
import { MiUser } from 'backend-upstream/entities';
import type { DatabaseSource } from '../platform/database/connection.js';
import type { RedisConnection } from '../platform/redis-connection.js';
declare const db: DatabaseSource;
declare const maybe: DatabaseSource | undefined;
declare const redis: RedisConnection;
`;

const examples = Object.fromEntries([
	...Object.values(reported).map(([code]) => code),
	...Object.values(passed),
	'db.query(\'\');\ndb.query(\'\');\nredis.get(\'\');',
	unreadable,
	propertyNames,
].map((code, index) => [`composition/layer-rules-example-${index}.ts`, `${header}${code}\nexport {};\n`]));
const program = createProgram([], examples);
const fileOf = (code: string) => Object.keys(examples).find(file => examples[file] === `${header}${code}\nexport {};\n`)!;
const membersIn = (code: string) => {
	const { messages, violations } = lint('connectionMembers', fileOf(code), examples[fileOf(code)]!, { program });
	expect(messages).toHaveLength(violations.length);
	return violations.map(violation => violation.path.at(-1)).sort();
};

test.each(Object.entries(reported))('%s is reported', (_, [code, members]) => {
	expect(membersIn(code)).toEqual([...members].sort());
});

test.each(Object.entries(passed))('%s passes', (_, code) => {
	expect(membersIn(code)).toEqual([]);
});

test('destructuring the property names of a for-in loop passes', () => {
	expect(membersIn(propertyNames)).toEqual([]);
});

test('an exception admits up to the registered count of the registered member', () => {
	const code = 'db.query(\'\');\ndb.query(\'\');\nredis.get(\'\');';
	const file = fileOf(code);
	const messagesWith = (members: Record<string, Record<string, number>>) => lint('connectionMembers', file, examples[file]!, { program, exceptions: { connectionMembers: { [file]: members } } }).messages;

	expect(messagesWith({ typeorm: { query: 2 }, ioredis: { get: 1 } })).toEqual([]);
	expect(messagesWith({ typeorm: { query: 2 } })).toEqual([
		'`composition` は、接続を渡すだけにします。`ioredis` が宣言した `get` を参照できません（規約 3.21。`docs/backend-next/layer-rules/03-composition.md`）',
	]);
	expect(messagesWith({ typeorm: { query: 1 }, ioredis: { get: 1 } })).toEqual(Array(2).fill(
		'`composition` は、接続を渡すだけにします。`typeorm` が宣言した `query` を参照できません。例外の一覧の登録は1件で、今は2件です（規約 3.19。`docs/backend-next/layer-rules/03-composition.md`）',
	));
});

test('a destructuring assignment whose source type is unknown fails instead of passing', () => {
	const { messages, violations } = lint('connectionMembers', fileOf(unreadable), examples[fileOf(unreadable)]!, { program });
	expect(violations).toEqual([]);
	expect(messages.length).toBeGreaterThan(0);
	expect(messages.every(message => message.startsWith('分割代入の元の値の型を読めない'))).toBe(true);
});

test('the check fails instead of passing when it cannot read types', () => {
	const code = 'export const a = 1;';
	expect(() => lint('connectionMembers', 'composition/a.ts', code)).toThrow('型の情報を読めない');

	const file = 'composition/without-connection.ts';
	const untyped = createProgram([], { [file]: code });
	expect(untyped.getSourceFiles().some(source => source.fileName.includes('/node_modules/typeorm/'))).toBe(false);
	expect(() => lint('connectionMembers', file, code, { program: untyped })).toThrow('型の宣言を読み込めない');
});

test('the examples are valid TypeScript, so that no reference is missed as an unknown type', () => {
	const errors = Object.keys(examples).filter(file => file !== fileOf(propertyNames)).flatMap(file => ts.getPreEmitDiagnostics(program, program.getSourceFiles().find(source => source.fileName.endsWith(file)))
		.map(diagnostic => `${file}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`));
	expect(errors).toEqual([]);
});
