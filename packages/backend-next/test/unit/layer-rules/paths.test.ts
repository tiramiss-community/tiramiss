/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { describe, expect, test } from 'vitest';
import { rules } from '../../../layer-rules/eslint-plugin.js';
import { checkBuiltPaths, checkDocumentPaths, checkFixedFiles, pastRecords, readDocuments, readTests } from './paths.js';

/** Written apart, so that the check of this directory does not read the examples as paths. */
const built = 'built';

test('the files that scripts read by path have not moved', () => {
	expect(checkFixedFiles(rules.paths.fixedFiles)).toEqual([]);
});

test('every path of src and test in the current documents exists', () => {
	expect(checkDocumentPaths(readDocuments(), pastRecords)).toEqual([]);
});

test('every path of built in the tests has its source', () => {
	expect(checkBuiltPaths(readTests())).toEqual([]);
});

test('a moved file and an empty list of files fail', () => {
	expect(checkFixedFiles(['src/missing.ts'])).toEqual(['`src/missing.ts` は、今のパスから動かせません（規約 10.1。`docs/backend-next/layer-rules/10-moving-files.md`）']);
	expect(checkFixedFiles([])).toEqual([expect.stringContaining('規約 10.1')]);
});

describe('the paths in a document', () => {
	const existing = '`src/platform/database/data-source.ts`';
	const check = (text: string) => checkDocumentPaths({ 'a.md': `${existing}\n${text}` }, []);

	test.each([
		['a missing file', '`src/missing.ts`', 'src/missing.ts'],
		['a missing test', '`test/unit/missing.test.ts` を実行する', 'test/unit/missing.test.ts'],
		['a line number', '`src/missing.ts:31-32`', 'src/missing.ts'],
		['an anchor', '[x](src/missing.ts#L3)', 'src/missing.ts'],
		['a link from another directory', '[x](../../packages/backend-next/src/missing.ts)', 'src/missing.ts'],
		['a path from src', '`../test/unit/missing.test.ts`', 'test/unit/missing.test.ts'],
		['text without spaces', 'は、src/missing.tsにある', 'src/missing.ts'],
		['the end of a sentence', 'See src/missing.ts.', 'src/missing.ts'],
		['a line break of a table', 'src/missing.ts<br>', 'src/missing.ts'],
		['a glob without a match', '`src/missing/**/*.ts`', 'src/missing/**/*.ts'],
		['one of several names', '`src/platform/database/{data-source,missing}.ts`', 'src/platform/database/{data-source,missing}.ts'],
	])('%s fails', (_, text, name) => {
		expect(check(text)).toEqual([`a.md:2: \`${name}\` が、\`packages/backend-next\` にありません。今のパスに直してください。別のパッケージのファイルは、\`packages/\` から書いてください（規約 10.3。\`docs/backend-next/layer-rules/10-moving-files.md\`）`]);
	});

	test.each([
		['an existing file with a line number', '`src/platform/database/data-source.ts:3`'],
		['a directory', '`src/platform/`'],
		['a glob with a match', '`test/unit/**/*.test.ts`'],
		['a part to be replaced', '`src/modules/<モジュール名>/public.ts` と `src/….ts`'],
		['a file of another package', '`packages/backend/src/missing.ts`'],
		['a path from a layer', '`platform/missing.ts`'],
	])('%s passes', (_, text) => {
		expect(check(text)).toEqual([]);
	});

	test('a past record is skipped, and has to exist', () => {
		const documents = { 'a.md': existing, 'record.md': '`src/missing.ts`' };
		expect(checkDocumentPaths(documents, ['record.md'])).toEqual([]);
		expect(checkDocumentPaths(documents, ['record.md', 'removed.md'])).toEqual([expect.stringContaining('`removed.md` がありません')]);
	});

	test('documents without a path fail', () => {
		expect(checkDocumentPaths({}, [])).toEqual([expect.stringContaining('規約 10.3')]);
		expect(checkDocumentPaths({ 'record.md': existing }, ['record.md'])).toEqual([expect.stringContaining('1つも読めません')]);
	});
});

describe('the paths of built in a test', () => {
	const check = (text: string) => checkBuiltPaths({ 'test/a.mjs': `'${built}/platform/database/data-source.js'\n${text}` });

	test.each([
		['a path from the package', `launch('${built}/platform/missing.js')`, `${built}/platform/missing.js`, 'src/platform/missing.ts'],
		['an import', `import '../../${built}/platform/missing.js';`, `../../${built}/platform/missing.js`, 'src/platform/missing.ts'],
		['a path from the repository', `'packages/backend-next/${built}/platform/missing.js'`, `packages/backend-next/${built}/platform/missing.js`, 'src/platform/missing.ts'],
		['a variable root', `\`\${root}/${built}/platform/missing.js\``, `\${root}/${built}/platform/missing.js`, 'src/platform/missing.ts'],
		['a variable name in a missing directory', `\`${built}/missing/\${ok ? 'a' : 'b'}.js\``, `${built}/missing/\${ok ? 'a' : 'b'}.js`, 'src/missing/'],
	])('%s fails', (_, text, name, source) => {
		expect(check(text)).toEqual([`test/a.mjs:2: \`${name}\` に対応する \`${source}\` がありません。今のパスに直してください（規約 10.5。\`docs/backend-next/layer-rules/10-moving-files.md\`）`]);
	});

	test.each([
		['a variable name in an existing directory', `\`${built}/platform/\${name}.js\``],
		['a file of another package', `'../../../backend-upstream/${built}/exports/missing.js' 'ioredis/${built}/missing.js'`],
		['a file that is not a script', `'${built}/_frontend_dist_' '${built}/meta.json'`],
	])('%s passes', (_, text) => {
		expect(check(text)).toEqual([]);
	});

	test('tests without a path fail', () => {
		expect(checkBuiltPaths({ 'test/a.mjs': '' })).toEqual([expect.stringContaining('規約 10.5')]);
	});
});
