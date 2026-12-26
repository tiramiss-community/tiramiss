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
	'a cast of a row with a default and of the remaining rows': ['const [first = null, ...others] = (await update.execute()).raw; export const views = [first as Row, others[0] as Row];', 2],
	'a cast of an optional and an asserted row': ['const result = await update.execute(); export const views = [result?.raw?.[0] as Row, result.raw![0]! as Row, (result.raw.at(0)) as Row, result[\'raw\'][0] as Row];', 4],
	'a cast of a row at a computed position': ['const { raw } = await update.execute(); export const f = (index: number) => raw[index] as Row; for (let i = 0; i < raw.length; i++) { toView(raw[i] as Row); }', 2],
	'a row of the entries': ['const { raw } = await update.execute(); export const found: unknown[] = []; for (const [index, row] of raw.entries()) { found.push(index + 1, row as Row, { ...row }); }', 2],
	'the last matching row': ['const { raw } = await update.execute(); const last = raw.findLast((row: any) => row.id === \'\'); export const view = last as Row; export const copy = { ...last };', 2],
	'a cast in a loop': ['for (const row of (await update.execute()).raw) { toView(row as Row); }', 1],
	'a cast in a callback': ['const result = await update.execute(); result.raw.map((row: unknown) => toView(row as Row)); void update.execute().then(({ raw }) => toView(raw[0] as Row));', 2],
	'a spread row': ['const result = await update.execute(); export const f = (game: Row) => ({ ...game, ...result.raw[0] });', 1],
	'a spread in a callback': ['const result = await update.execute(); export const rows = result.raw.map((row: any) => ({ ...row }));', 1],
	'a cast of a row of a copied array': ['const result = await update.execute(); const rows = [...result.raw]; export const first = rows[0] as Row; export const last = [...result.raw].sort()[0] as Row; export const one = [result.raw[0]] as Row[];', 3],
	'a spread row of a copied array': ['const result = await update.execute(); const rows = [...result.raw]; export const copy = { ...rows[0] };', 1],
	'a cast of the current row of reduce': ['const result = await update.execute(); export const total = result.raw.reduce((sum: any, row: any) => sum + (row as Row).id.length, 0);', 1],
	'an annotated current row of reduce': ['const result = await update.execute(); export const total = result.raw.reduce((sum: any, row: Row) => sum + row.id.length, 0);', 1],
	'an annotated constant': ['const result = await update.execute(); const rows: Row[] = result.raw; const [row]: Row[] = result.raw; export const views = [rows[0], row];', 2],
	'an annotated parameter of a callback': ['const result = await update.execute(); export const views = result.raw.map((row: Row) => toView(row)); export const others = result.raw.map(function (row: Row) { return toView(row); });', 2],
	'an assignment to a typed variable': ['let row: Row | null = null; row = (await update.execute()).raw[0] ?? null; export const view = row;', 1],
	'a row returned as a declared type': ['export async function f(): Promise<Row | null> { const result = await update.execute(); if (!result.raw[0]) { return null; } return result.raw[0]; } export const g = async (): Promise<Row[]> => (await update.execute()).raw; const { raw } = await update.execute(); export const h = function (): Row[] { return [...raw]; };', 3],
	'a row passed to a function that expects the columns': ['const result = await update.execute(); toView(result.raw[0]); [result.raw[0]].forEach(toView); export const view = new View(result.raw[0]);', 2],
	'a row assigned to a variable later': ['const { raw } = await update.execute(); let first; first = raw[0]; let second: any = null; [second] = raw; let third: any; for (third of raw) { toView(third as Row); } export const views = [first as Row, { ...second }];', 3],
	'a variable assigned from another one and back': ['const { raw } = await update.execute(); let first: any = null; let second: any = null; first = second; second = first; second = raw[0]; export const views = [first as Row, second as Row];', 2],
	'a row that a function of the file receives': ['const { raw } = await update.execute(); function read(row: any) { return row as Row; } const copy = (row: any) => ({ ...row }); const each = (row: any) => toView(row as Row); export const views = [read(raw[0]), copy(raw[0])]; raw.forEach(each);', 3],
	'a row that a function of the file returns': ['const read = async () => { const result = await update.execute(); if (!result.raw[0]) { return null; } return result.raw[0]; }; async function readAll() { return (await update.execute()).raw; } export const view = await read() as Row; export const copy = { ...await read() }; export const views = await readAll() as Row[];', 3],
	'a row that functions calling each other pass on': ['const { raw } = await update.execute(); function first(row: any, depth: number): any { return depth > 0 ? second(row, depth) : row; } function second(row: any, depth: number): any { return first(row, depth - 1); } export const view = first(raw[0], 3) as Row;', 1],
	'a row destructured into a typed variable': ['let row: Row | null = null; [row] = (await update.execute()).raw; export const view = row;', 1],
	'a row copied by Object.assign': ['const { raw } = await update.execute(); export const copy = Object.assign({}, raw[0]); export const other = Object.assign({ id: \'\' }, { name: \'\' }, raw[0]);', 2],
	'the remaining columns of a row': ['const { raw } = await update.execute(); const { id, ...rest } = raw[0]; export const views = [id, rest]; export const others = raw.map(({ id, ...others }: any) => [id, others]);', 2],
	'a result annotated with the columns of its rows': ['const result = await update.execute(); const { raw }: { raw: Row[] } = result; const typed: { raw: Row[] } = await update.execute(); export const views = [raw[0], typed.raw[0]];', 2],
	'an annotated parameter of a comparison and an annotated accumulator that starts with a row': ['const { raw } = await update.execute(); raw.sort((a: Row, b: any) => a.id < b.id ? -1 : 1); export const last = raw.reduce((found: Row, row: any) => found.id > row.id ? found : row);', 2],
	'a result annotated in a callback': ['export const views = update.execute().then(({ raw }: { raw: Row[] }) => raw[0]);', 1],
	'a row returned by a callback on the result': ['const first = await update.execute().then(result => result.raw[0]); export const views = [first as Row, { ...first }];', 2],
	'a row returned by a callback of an array method': ['const { raw } = await update.execute(); const flat = raw.flatMap((row: any) => [row]); const last = raw.reduce((found: any, row: any) => row, null); const start = raw.reduce((found: any) => found); const caught = await Promise.resolve(null).then(() => raw[0]).catch(() => null); const failed = await Promise.resolve(null).catch(() => raw[0]); export const views = [flat[0] as Row, last as Row, start as Row, caught as Row, failed as Row];', 5],
	'a row that a helper returns to one of its callers': ['const { raw } = await update.execute(); function first(items: any[]) { return items[0]; } const hydrated = hydrate(MiChatRoom, raw); export const views = [{ ...first(hydrated) }, { ...first(raw) }, first(raw) as Row];', 2],
	'a row that goes through a helper twice': ['const { raw } = await update.execute(); const same = (row: any) => row; export const view = same(same(raw[0])) as Row;', 1],
	'a row that a callback of map returns': ['const { raw } = await update.execute(); export function h(): Row[] { return raw.map((row: any) => { return row; }); }', 1],
	'a row that a named callback returns': ['const { raw } = await update.execute(); const keep = (row: any) => row; function first(rows: any[]) { return rows[0]; } export const views = [raw.map(keep)[0] as Row, { ...raw.map(keep)[0] }, { ...hydrate(MiChatRoom, raw).map(keep)[0] }]; export const view = await update.execute().then(result => result.raw).then(first) as Row;', 3],
	'a row in a chain of callbacks on the result': ['export const a = update.execute().then(result => result.raw[0]).then(row => row as Row); export const b = update.execute().then(result => result.raw[0]).then(row => ({ ...row }));', 2],
	'a cast of a checked row and of one returned after a failure': ['const { raw } = await update.execute(); const failed = await Promise.resolve(null).then(null, () => raw[0]); export const views = [(raw[0] satisfies unknown) as Row, failed as Row];', 2],
	'an annotated array with a default': ['const { raw } = await update.execute(); const [first = null]: (Row | null)[] = raw; export const copy = { ...first };', 1],
	'a cast of the whole result': ['const result = await update.execute() as { raw: Row[] }; export const view = result.raw[0]; export const other = (<{ raw: Row[] }> await update.execute()).raw; export const unsafe = (await update.execute()) as unknown as { raw: Row[] };', 3],
	'a row given to an annotated function that is also called': ['const { raw } = await update.execute(); const copy = (row: Row) => ({ ...row }); raw.map(copy); export const view = copy(raw[0]);', 2],
	'a row in the remaining parameters of a helper': ['const { raw } = await update.execute(); function first(...rows: any[]) { return rows[0]; } const second = (id: string, ...rows: any[]) => { const [, found] = rows; return found; }; function all(...rows: any[]) { return rows; } export const views = [{ ...first(raw[0]) }, { ...first(raw[0], null) }, { ...second(\'\', null, raw[0]) }, { ...all(null, raw[0])[1] }, { ...first(...raw) }, { ...first(...[], raw[0]) }]; function read(...rows: any[]) { return rows[0] as Row; } read(raw[0]); raw.map((...rows: any[]) => ({ ...rows[0] }));', 8],
	'a cast of the promise of a result': ['const result = await (update.execute() as Promise<{ raw: Row[] }>); export const view = result.raw[0]; export const other = <Promise<{ raw: Row[] }>>update.execute();', 2],
	'an annotated promise of a result': ['const pending: Promise<{ raw: Row[] }> = update.execute(); export const f = async () => (await pending).raw[0];', 1],
	'a row of a result annotated without the columns': ['const result: { raw: unknown[] } = await update.execute(); export const row = result.raw[0] as Row;', 1],
	'a row of a result cast without the columns': ['const result = await update.execute() as { raw: unknown[] }; export const rows = result.raw as Row[];', 1],
	'a row of a result received in other direct ways': ['const pending: Promise<{ raw: unknown[] }> = update.execute(); export const a = (await pending).raw[0] as Row; const { raw }: { raw: unknown[] } = await update.execute(); export const b = raw[0] as Row; export const c = (await update.execute() as { raw: unknown[] }).raw[0] as Row;', 3],
	'a result passed to a function that expects the columns of its rows': ['function first(result: { raw: Row[] }) { return result.raw[0]; } first(await update.execute()); function read({ raw }: { raw: Row[] }) { return raw[0]; } read(await update.execute()); const later = async (pending: Promise<{ raw: Row[] }>) => (await pending).raw[0]; void later(update.execute()); const optional = (result?: { raw: Row[] }) => result?.raw[0]; optional(await update.execute());', 4],
	'a result passed to a function by name': ['function read({ raw }: { raw: Row[] }) { return raw[0]; } export const view = update.execute().then(read);', 1],
	'rows that go through methods of the standard library': ['const { raw } = await update.execute(); export const views = [raw.map((row: any) => row) as Row[], (raw as unknown[]).map(row => row) as Row[], (raw as unknown[]).slice(0) as Row[]]; void update.execute().then(({ raw }) => raw as Row[]); const list: any[] = raw; list.forEach(row => ({ ...row })); for (const [, row] of list.entries()) { toView(row as Row); }', 6],
	'a row in the remaining elements of the remaining parameters': ['const { raw } = await update.execute(); const second = (...rows: any[]) => { const [, ...rest] = rows; return rest[0]; }; export const view = { ...second(null, raw[0]) }; const last = (...rows: any[]) => { [, ...rows] = rows; return rows[0]; }; export const other = { ...last(null, raw[0]) };', 2],
};
const passed: Record<string, string> = {
	'rows passed to a shared function that takes unknown rows': 'const { raw } = await update.execute(); export const rows = hydrate(MiChatRoom, raw); export const row = hydrateOne(raw[0]); export const all = raw.map((item: Record<string, unknown>) => hydrateOne(item)); export const f = () => hydrateGeneric(raw).map(toView);',
	'a result passed to a shared function': 'export const f = async () => hydrateResult(await update.execute());',
	'a check that a row exists': 'const result = await update.execute(); export const f = () => { if (!result.raw[0]) { throw new Error(); } return result.raw.length > 0; };',
	'the accumulator of reduce': 'const result = await update.execute(); export const count = result.raw.reduce((total: number, row: unknown) => total + Number(row != null), 0); export const ids = result.raw.reduce((all: Row, row: any) => ({ ...all, id: row.id }), { id: \'\', name: \'\' });',
	'a copied array passed to a shared function': 'const { raw } = await update.execute(); const rows = [...raw]; export const views = hydrate(MiChatRoom, rows); export const names = [raw[0].name] as string[];',
	'rows that stay inside the adapter': 'const { raw } = await update.execute(); export const byId = new Map(raw.map((row: Record<string, unknown>) => [row.id, row])); export const later = update.execute().then(({ raw }) => raw); const read = async () => { const result = await update.execute(); return result.raw; }; export const rows = hydrate(MiChatRoom, await read());',
	'a row returned as an unknown row': 'const { raw } = await update.execute(); export const f = async (): Promise<Record<string, unknown> | null> => raw[0] ?? null; export function g(): unknown[] { return raw; }',
	'the position of the entries': 'const { raw } = await update.execute(); for (const [index, row] of raw.entries()) { hydrateOne(row); console.log(index as number, row.id as string); }',
	'a column chosen by its name': 'const { raw } = await update.execute(); const row = raw[0]; export const f = (key: \'id\' | \'name\') => row[key] as string; export const g = (key: string) => raw[0][key] as string;',
	'columns written one by one': 'const [row] = (await update.execute()).raw; const { id } = row; export const f = () => ({ id: id as string, name: row.name as string });',
	'an unknown row': 'const row: unknown = (await update.execute()).raw[0]; const rows: Record<string, unknown>[] = (await update.execute()).raw; export const f = () => [hydrateOne(rows[0]), row === null];',
	'a type that refers to itself without a column': 'type Rows = { [key: string]: Rows }; type Nested = { [key: string]: Nested | null }; const rows: Rows = (await update.execute()).raw; const nested: Nested = (await update.execute()).raw; export const f = () => [rows, nested].length;',
	'the affected count': 'export const f = async () => (await update.execute()).affected as number;',
	'a raw of another type': 'const channel = { raw: { id: \'\' } }; export const copy = { ...channel.raw }; export const f = () => channel.raw as Row; const { raw } = channel; export const g = () => raw as Row;',
	'the raw rows of a query': 'export const f = async () => (await select.getRawAndEntities()).raw as Row[];',
	'another value with the same name in an inner scope': 'const { raw } = await update.execute(); export const count = raw.length; export const f = (raw: unknown) => raw as Row; function first([raw]: unknown[]) { return raw as Row; } first([]);',
	'columns of a row assigned to a variable later': 'const { raw } = await update.execute(); let first; first = raw[0]; export const view = { id: first.id as string, name: first.name as string }; let second: any = null; second = { id: \'\' }; export const other = second as Row;',
	'columns that a function of the file receives and returns': 'const { raw } = await update.execute(); function read(row: any) { return { id: row.id as string, name: row.name as string }; } const cast = (row: any) => row as Row; export const views = [read(raw[0]), { ...read(raw[0]) }, read(raw[0]) as Row, cast({ id: \'\', name: \'\' })]; const id = (row: any) => row.id; export const first = id(raw[0]) as string;',
	'copied columns in Object.assign': 'const { raw } = await update.execute(); export const copy = Object.assign({}, { id: raw[0].id }); export const changed = Object.assign(raw[0], { id: \'\' });',
	'the remaining values next to the rows': 'const { raw, ...others } = await update.execute(); export const f = () => [raw.length, others]; const { id, ...rest } = hydrateOne(raw[0]); export const g = () => [id, rest];',
	'a result annotated without the columns of its rows': 'const result = await update.execute(); const { raw }: { raw: unknown[] } = result; const typed: UpdateResult = result; export const f = () => [raw.length, typed.raw.length];',
	'a comparison of unknown rows': 'const { raw } = await update.execute(); raw.sort((a: any, b: Record<string, unknown>) => a.id === b.id ? 0 : 1); export const last = raw.reduce((found: any, row: any) => found.id > row.id ? found : row);',
	'a result annotated in a callback without the columns of its rows': 'export const rows = update.execute().then(({ raw }: { raw: unknown[] }) => raw.length); export const all = update.execute().then((result: UpdateResult) => result.raw.length);',
	'columns returned by a callback': 'const first = await update.execute().then(result => ({ id: result.raw[0].id, name: \'\' })); const { raw } = await update.execute(); const all = raw.flatMap((row: any) => [{ id: row.id }]); const last = raw.reduce((found: any, row: any) => ({ id: row.id }), null); export const views = [first as Row, { ...first }, { ...all[0] }, { ...last }];',
	'other values that a helper returns': 'const { raw } = await update.execute(); function first(items: any[]) { return items[0]; } const hydrated = hydrate(MiChatRoom, raw); first(raw); export const views = [{ ...first(hydrated) }, first(hydrated) as Row];',
	'columns that a callback of map returns': 'const { raw } = await update.execute(); const keep = (row: any) => row; const copy = (row: any) => ({ id: row.id, name: row.name }); export const views = [raw.map(copy)[0] as Row, { ...raw.map((row: any) => ({ id: row.id }))[0] }, { ...[{ id: \'\' }].map(keep)[0] }]; export const byId = new Map<string, Row>(raw.map((row: any) => [row.id, copy(row)]));',
	'columns in a chain of callbacks on the result': 'export const f = () => update.execute().then(result => result.raw[0]).then(row => ({ id: row.id, name: \'\' })).then(row => ({ ...row }) as Row);',
	'a cast of the whole result without the columns of its rows': 'export const a = (await update.execute() as { raw: unknown[] }).raw; export const b = (await update.execute()) as UpdateResult; export const c = (await update.execute() as { affected?: number }).affected;',
	'an annotated function that is only used for copied rows': 'const { raw } = await update.execute(); function copy(row: Row) { return { ...row }; } const other = (row: Row) => ({ ...row }); hydrate(MiChatRoom, raw); export const views = [hydrateGeneric(raw).map(copy), hydrateGeneric(raw).map(other)];',
	'other values in the remaining parameters of a helper': 'const { raw } = await update.execute(); function first(...rows: any[]) { return rows[0]; } const second = (id: string, ...rows: any[]) => { const [, found] = rows; return found; }; const [hydrated] = hydrate(MiChatRoom, raw); first(raw[0]); export const views = [{ ...first(hydrated) }, { ...first(hydrated, raw[0]) }, { ...second(\'\', raw[0], hydrated) }, first(hydrated) as Row]; function read(...rows: any[]) { return rows[0] as Row; } read(hydrated, raw[0]); raw.map((...rows: any[]) => ({ ...rows[1] }));',
	'a promise of a result without the columns of its rows': 'const pending: Promise<{ raw: unknown[] }> = update.execute(); const typed: Promise<UpdateResult> = update.execute(); export const f = async () => [(await pending).raw, (await typed).raw, (await (update.execute() as Promise<{ raw: unknown[] }>)).raw, (await (update.execute() as Promise<UpdateResult>)).raw];',
	'a result annotated without the columns and passed to a shared function': 'const result: { raw: Record<string, unknown>[] } = await update.execute(); export const rows = hydrate(MiChatRoom, result.raw); const cast = await update.execute() as { raw: Record<string, unknown>[] }; export const row = hydrateOne(cast.raw[0]); const channel: { raw: unknown[] } = { raw: [] }; export const other = channel.raw[0] as Row;',
	'a result passed to a function without the columns of its rows': 'function count(result: { raw: unknown[] }) { return result.raw.length; } count(await update.execute()); function all({ raw }: UpdateResult) { return raw.length; } all(await update.execute()); function first(result: { raw: Row[] }) { return result.raw[0]; } first({ raw: [] });',
	'methods with the name of one that every object has': 'const helper = { toString(read: (value: unknown) => Row) { return read({ id: \'\', name: \'\' }); }, valueOf(read: (value: unknown) => Row) { return read(null); } }; helper.toString(value => value as Row); helper.valueOf(value => value as Row);',
	'methods of the file with the name of one of the standard library': 'const { raw } = await update.execute(); const adapter = { map(read: () => any) { const row = read(); return { id: row.id, name: row.name }; }, find(read: (row: any) => any) { return read({ id: \'\', name: \'\' }); }, entries(): [number, any][] { return []; } }; export const copied = adapter.map(() => raw[0]) as Row; export const found = { ...adapter.find(() => raw[0]) }; const own = { rows: raw, map(read: (row: any) => Row) { return read({}); } }; own.map(row => row as Row); class Rows { forEach(read: (row: any) => void) { read({ id: \'\' }); } } const rows: any = raw; ((_: unknown) => new Rows())(rows).forEach(row => ({ ...row }));',
	'an assign of the file': 'const { raw } = await update.execute(); { const Object = { assign(target: unknown, row: any) { return { target, id: row.id }; } }; Object.assign({}, raw[0]); }',
	'other values in the remaining elements of the remaining parameters': 'const { raw } = await update.execute(); const second = (...rows: any[]) => { const [, ...rest] = rows; return rest[0]; }; export const view = { ...second(raw[0], null) };',
};
/** The same function written in place, declared, and kept in a constant. */
const writtenAs = (parameters: string, body: string, use: (callback: string) => string) => ({
	'written in place': use(`(${parameters}) => ${body}`),
	'declared': `function callback(${parameters}) { return ${body}; } ${use('callback')}`,
	'kept in a constant': `const callback = (${parameters}) => ${body}; ${use('callback')}`,
});
const callbacks: Record<string, [parameters: string, body: string, use: (callback: string) => string]> = {
	'casts a row': ['row: any', 'row as Row', callback => `rows.map(${callback});`],
	'spreads a row': ['row: any', '({ ...row })', callback => `rows.map(${callback});`],
	'annotates a row': ['row: Row', '({ ...row })', callback => `rows.map(${callback});`],
	'returns a row that is cast': ['row: any', 'row', callback => `export const view = rows.map(${callback})[0] as Row;`],
	'annotates the compared rows': ['a: Row, b: any', 'a.id === b.id ? 0 : 1', callback => `rows.sort(${callback});`],
	'annotates a row of a promise': ['row: Row', '({ ...row })', callback => `void Promise.resolve(null).then(() => rows[0]).then(${callback});`],
};
for (const [name, [parameters, body, use]] of Object.entries(callbacks)) {
	for (const [place, code] of Object.entries(writtenAs(parameters, body, use))) {
		reported[`a callback that ${name}, ${place}`] = [`const { raw: rows } = await update.execute(); ${code}`, 1];
		passed[`a callback that ${name} on copied rows, ${place}`] = `const rows: any[] = hydrate(MiChatRoom, (await update.execute()).raw); ${code}`;
	}
}
for (const [place, code] of Object.entries(writtenAs('{ raw }: { raw: Row[] }', 'raw[0]', callback => `export const view = update.execute().then(${callback});`))) {
	reported[`a callback that annotates the result, ${place}`] = [code, 1];
}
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
declare function hydrateOne(row?: Record<string, unknown> | null): Row;
declare class View { constructor(row: Row) }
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
		'`RETURNING` の行は、項目を書いた業務の型に写します。`raw` の行に業務の型を付けたり、展開したりできません。例外の一覧の登録は1件で、今は2件です（規約 6.2、6.18。`docs/backend-next/layer-rules/06-platform.md`）',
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
