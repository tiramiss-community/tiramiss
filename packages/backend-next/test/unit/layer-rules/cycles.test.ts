/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { describe, expect, test } from 'vitest';
import { exceptions } from '../../../layer-rules/eslint-plugin.js';
import { checkCycles, readSources } from './cycles.js';
import { findStaleExceptions } from './lint.js';

const edgesOf = (sources: Record<string, string>) => checkCycles(sources, {}).violations.map(({ path: [, unit, from, to] }) => `${unit}: ${from} > ${to}`);

test('src has no import cycle beyond the registered edges, and every registered edge is still in a cycle', () => {
	const { messages, violations } = checkCycles(readSources(), exceptions.cycles);

	expect(messages).toEqual([]);
	expect(findStaleExceptions({ cycles: exceptions.cycles }, violations)).toEqual([]);
}, 60000);

describe('the edges of a cycle', () => {
	test.each([
		['import', 'import { b } from \'./b.js\';'],
		['type import', 'import type { B } from \'./b.js\';'],
		['export from', 'export { b } from \'./b.js\';'],
		['export all', 'export * from \'./b.js\';'],
		['dynamic import', 'const load = () => import(\'./b.js\');'],
		['dynamic import of a constant', 'const name = \'./b.js\';\nconst load = () => import(name);'],
		['import in a type', 'type B = import(\'./b.js\').B;'],
		['typeof import', 'type B = typeof import(\'./b.js\');'],
		['require without an extension', 'const b = require(\'./b\');'],
		['created require under another name', 'import { createRequire as makeRequire } from \'node:module\';\nconst load = makeRequire(import.meta.url);\nload(\'./b.js\');'],
		['created require', 'const load = createRequire(import.meta.url);\nload(\'./b.js\');'],
	])('%s makes an edge', (_, code) => {
		expect(edgesOf({ 'http/a.ts': code, 'http/b.ts': 'import \'./a.js\';' })).toEqual(['files: http/a.ts > http/b.ts', 'files: http/b.ts > http/a.ts']);
	});

	test('a file that imports itself is a cycle', () => {
		expect(edgesOf({ 'http/a.ts': 'import type { A } from \'./a.js\';' })).toEqual(['files: http/a.ts > http/a.ts']);
	});

	test('every edge between files that reach each other counts, and the ones that only touch the cycle do not', () => {
		expect(edgesOf({
			'http/a.ts': 'import \'./b.js\';\nimport \'./leaf.js\';',
			'http/b.ts': 'import \'./c.js\';\nimport \'./a.js\';',
			'http/c.ts': 'import \'./a.js\';',
			'http/leaf.ts': 'import \'hono\';',
			'http/user.ts': 'import \'./a.js\';',
		})).toEqual(['files: http/a.ts > http/b.ts', 'files: http/b.ts > http/c.ts', 'files: http/b.ts > http/a.ts', 'files: http/c.ts > http/a.ts']);
	});

	test('separate cycles are told apart', () => {
		expect(checkCycles({
			'http/a.ts': 'import \'./b.js\';\nimport \'./c.js\';',
			'http/b.ts': 'import \'./a.js\';',
			'http/c.ts': 'import \'./d.js\';',
			'http/d.ts': 'import \'./c.js\';',
		}, {}).messages).toHaveLength(2);
	});

	test('modules can be in a cycle while their files are not', () => {
		expect(edgesOf({
			'modules/role/a.ts': 'import \'../drive/public.js\';',
			'modules/role/public.ts': 'export { b } from \'./b.js\';',
			'modules/role/b.ts': '',
			'modules/drive/public.ts': 'export { c } from \'./c.js\';',
			'modules/drive/c.ts': '',
			'modules/drive/d.ts': 'import type { B } from \'../role/public.js\';',
		})).toEqual(['modules: drive > role', 'modules: role > drive']);
	});

	test('an import of a declaration file is followed', () => {
		const code = 'import type { B } from \'./b.js\';';
		expect(edgesOf({ 'http/a.ts': code, 'http/b.d.ts': 'export type B = string;' })).toEqual([]);
		expect(edgesOf({ 'http/a.ts': code, 'http/b.d.ts': 'import type { A } from \'./a.js\';' })).toEqual(['files: http/a.ts > http/b.d.ts', 'files: http/b.d.ts > http/a.ts']);
	});

	test('an import of JSON makes no edge', () => {
		expect(edgesOf({ 'http/a.ts': 'import data from \'./data.json\' with { type: \'json\' };' })).toEqual([]);
	});

	test('a one-way chain has none', () => {
		expect(edgesOf({ 'modules/role/a.ts': 'import \'../drive/public.js\';', 'modules/drive/public.ts': 'export { c } from \'./c.js\';', 'modules/drive/c.ts': '' })).toEqual([]);
	});
});

test('an exception admits only the registered edge, and the message lists every import of the cycle', () => {
	const sources = {
		'modules/role/a.ts': 'import \'../drive/a.js\';\nimport type { B } from \'../drive/b.js\';',
		'modules/drive/a.ts': '',
		'modules/drive/b.ts': '\nimport \'../role/c.js\';',
		'modules/role/c.ts': '',
	};

	expect(checkCycles(sources, { modules: { role: ['drive'], drive: ['role'] } }).messages).toEqual([]);
	expect(checkCycles(sources, { modules: { role: ['drive'] } }).messages).toEqual([[
		'モジュールの間で、import が循環しています。型だけの import でも、循環は作れません（規約 5.21。`docs/backend-next/layer-rules/05-modules.md`）',
		'  drive → role: modules/drive/b.ts:2',
		'  role → drive（例外に登録済み）: modules/role/a.ts:1、modules/role/a.ts:2',
	].join('\n')]);
	expect(checkCycles({ 'http/a.ts': 'import \'./a.js\';' }, { files: { 'http/b.ts': ['http/a.ts'] } }).messages).toEqual([[
		'ファイルの間で、import が循環しています。型だけの import でも、循環は作れません（規約 3.11、5.21。`docs/backend-next/layer-rules/03-composition.md`、`docs/backend-next/layer-rules/05-modules.md`）',
		'  http/a.ts → http/a.ts: http/a.ts:1',
	].join('\n')]);
});

test('sources that cannot be followed fail instead of having no cycle', () => {
	expect(() => checkCycles(readSources(import.meta.filename), {})).toThrow('ファイルを1つも読めない');
	expect(() => checkCycles({ 'http/a.ts': '\nimport \'./missing.js\';' }, {})).toThrow('http/a.ts:2 が import する `http/missing.ts` が無い');
	expect(() => checkCycles({ 'http/a.ts': 'const load = createRequire(import.meta.url);\nload(\'./user.service\');', 'http/user.service.ts': 'import \'./a.js\';' }, {})).toThrow('http/a.ts:2 が import する `http/user.service` が無い');
	expect(() => checkCycles({ 'http/a.ts': 'import \'./b.mjs\';' }, {})).toThrow('http/a.ts:1 が import する `http/b.mts` が無い');
	expect(() => checkCycles({ 'http/a.ts': 'import(name);' }, {})).toThrow('http/a.ts:1 の読み込み先を調べられません');
	expect(() => checkCycles({ 'http/a.ts': 'import {' }, {})).toThrow('http/a.ts');
});
