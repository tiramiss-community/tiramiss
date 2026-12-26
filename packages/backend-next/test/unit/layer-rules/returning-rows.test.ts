/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import ts from 'typescript';
import { expect, test } from 'vitest';
import { createProgram, lint } from './lint.js';

const reported: Record<string, [string, number]> = {
	'a cast of the rows': ['export const f = async () => ((await update.execute()).raw as Row[])[0];', 1],
	'a cast of one row': ['const result = await update.execute(); export const f = () => (result.raw[0] as Row | undefined) ?? null;', 1],
	'a cast by way of unknown': ['const result = await update.execute(); export const row = result.raw as unknown as Row[];', 1],
	'a cast in angle brackets': ['const result = await update.execute(); export const rows = <Row[]>result.raw;', 1],
	'a cast that is mapped to columns afterwards': ['const result = await update.execute(); const row = (result.raw as Row[])[0]!; export const view = { id: row.id };', 1],
	'a cast passed to a function': ['const result = await update.execute(); toView(result.raw[0] as Row);', 1],
	'rows of an insert and a delete': ['export const a = (await insert.execute()).raw as Row[]; export const b = (await remove.execute()).raw as Row[];', 2],
	'a cast of an alias': ['const result = await update.execute(); const rows = result.raw; const row = rows[0]; export const view = row as Row;', 1],
	'a cast of a destructured row': ['const { raw } = await update.execute(); const { raw: [first] } = await update.execute(); const [second] = raw; export const views = [raw as Row[], first as Row, second as Row];', 3],
	'a cast of an optional and an asserted row': ['const result = await update.execute(); export const views = [result?.raw?.[0] as Row, result.raw![0]! as Row, (result.raw.at(0)) as Row, result[\'raw\'][0] as Row];', 4],
	'a cast in a loop': ['for (const row of (await update.execute()).raw) { toView(row as Row); }', 1],
	'a cast in a callback': ['const result = await update.execute(); result.raw.map((row: unknown) => toView(row as Row)); void update.execute().then(({ raw }) => toView(raw[0] as Row));', 2],
	'a spread row': ['const result = await update.execute(); export const f = (game: Row) => ({ ...game, ...result.raw[0] });', 1],
	'a spread in a callback': ['const result = await update.execute(); export const rows = result.raw.map((row: any) => ({ ...row }));', 1],
	'an annotated constant': ['const result = await update.execute(); const rows: Row[] = result.raw; const [row]: Row[] = result.raw; export const views = [rows[0], row];', 2],
	'an annotated parameter of a callback': ['const result = await update.execute(); export const views = result.raw.map((row: Row) => toView(row));', 1],
	'an assignment to a typed variable': ['let row: Row | null = null; row = (await update.execute()).raw[0] ?? null; export const view = row;', 1],
	'a returned row': ['export async function f() { const result = await update.execute(); if (!result.raw[0]) { return null; } return result.raw[0]; } export const g = async (): Promise<Row[]> => (await update.execute()).raw;', 2],
	'a returned row in an object, an array and a branch': ['const { raw } = await update.execute(); export const f = () => ({ row: raw[0] }); export const g = () => [...raw]; export const h = () => raw.length === 0 ? null : raw[0];', 3],
	'a row passed to a function that expects the columns': ['const result = await update.execute(); toView(result.raw[0]); [result.raw[0]].forEach(toView);', 1],
};
const passed: Record<string, string> = {
	'rows passed to a shared function that takes unknown rows': 'const { raw } = await update.execute(); export const rows = hydrate(MiChatRoom, raw); export const row = hydrateOne(raw[0]); export const all = raw.map((item: Record<string, unknown>) => hydrateOne(item)); export const f = () => hydrateGeneric(raw).map(toView);',
	'a result passed to a shared function': 'export const f = async () => hydrateResult(await update.execute());',
	'a check that a row exists': 'const result = await update.execute(); export const f = () => { if (!result.raw[0]) { throw new Error(); } return result.raw.length > 0; };',
	'columns written one by one': 'const [row] = (await update.execute()).raw; const { id } = row; export const f = () => ({ id: id as string, name: row.name as string });',
	'an unknown row': 'const row: unknown = (await update.execute()).raw[0]; const rows: Record<string, unknown>[] = (await update.execute()).raw; export const f = () => hydrateOne(row ?? rows[0]);',
	'the affected count': 'export const f = async () => (await update.execute()).affected as number;',
	'a raw of another type': 'const channel = { raw: { id: \'\' } }; export const copy = { ...channel.raw }; export const f = () => channel.raw as Row; const { raw } = channel; export const g = () => raw as Row;',
	'the raw rows of a query': 'export const f = async () => (await select.getRawAndEntities()).raw as Row[];',
	'another value with the same name in an inner scope': 'const { raw } = await update.execute(); export const count = raw.length; export const f = (raw: unknown) => raw as Row;',
};
const header = `
import { MiChatRoom } from 'backend-upstream/entities';
import type { DeleteQueryBuilder, InsertQueryBuilder, ObjectLiteral, SelectQueryBuilder, UpdateQueryBuilder, UpdateResult } from 'typeorm';
interface Row { id: string; name: string }
declare const select: SelectQueryBuilder<MiChatRoom>;
declare const update: UpdateQueryBuilder<MiChatRoom>;
declare const insert: InsertQueryBuilder<MiChatRoom>;
declare const remove: DeleteQueryBuilder<MiChatRoom>;
declare function toView(row: Row): { id: string };
declare function hydrate<T>(entity: new () => T, rows: ObjectLiteral[]): T[];
declare function hydrateOne(row: unknown): Row;
declare function hydrateGeneric<T extends ObjectLiteral>(rows: T[]): Row[];
declare function hydrateResult(result: UpdateResult): Row[];
`;
const twice = 'const result = await update.execute();\nexport const a = result.raw as Row[];\nexport const b = result.raw as Row[];';
const codes = [...Object.values(reported).map(([code]) => code), ...Object.values(passed), twice];
const fileOf = (code: string) => `platform/database/layer-rules-example-${codes.indexOf(code)}.ts`;
const examples = Object.fromEntries(codes.map(code => [fileOf(code), `${header}${code}\nexport {};\n`]));
const program = createProgram([], examples);
const check = (code: string, exceptions = {}) => lint('returningRows', fileOf(code), examples[fileOf(code)]!, { program, exceptions });

test.each(Object.entries(reported))('%s is reported', (_, [code, count]) => {
	const { messages, violations } = check(code);
	expect(violations).toEqual(Array(count).fill({ path: ['returningRows', fileOf(code)], counted: true }));
	expect(messages).toHaveLength(count);
});

test.each(Object.entries(passed))('%s passes', (_, code) => {
	expect(check(code)).toEqual({ messages: [], violations: [] });
});

test('an exception admits up to the registered count of the file', () => {
	expect(check(twice, { returningRows: { [fileOf(twice)]: 2 } }).messages).toEqual([]);
	expect(check(twice, { returningRows: { [fileOf(twice)]: 1 } }).messages).toEqual(Array(2).fill(
		'`RETURNING` の行は、項目を書いた業務の型に写します。`raw` の行に型を付けたり、展開したり、そのまま返したりできません。例外の一覧の登録は1件で、今は2件です（規約 6.2、6.18。`docs/backend-next/layer-rules/06-platform.md`）',
	));
});

test('only platform/database is checked', () => {
	expect(lint('returningRows', 'platform/a.ts', examples[fileOf(twice)]!)).toEqual({ messages: [], violations: [] });
});

test('the check fails instead of passing when it cannot read types', () => {
	const code = 'export const a = 1;';
	expect(() => lint('returningRows', 'platform/database/a.ts', code)).toThrow('型の情報を読めない');

	const file = 'platform/database/without-typeorm.ts';
	expect(() => lint('returningRows', file, code, { program: createProgram([], { [file]: code }) })).toThrow('宣言を読み込めない');
});

test('the examples are valid TypeScript, so that no row is missed as an unknown type', () => {
	const errors = Object.keys(examples).flatMap(file => ts.getPreEmitDiagnostics(program, program.getSourceFiles().find(source => source.fileName.endsWith(file)))
		.map(diagnostic => `${file}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`));
	expect(errors).toEqual([]);
});
