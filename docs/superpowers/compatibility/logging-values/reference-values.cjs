/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const ts = require('../../../../packages/backend-next/node_modules/typescript');
const commit = '8e07cf085adf7009583d234a208e30436f020e26';
const path = 'packages/backend/src/logging/LogNormalizer.ts';
const digest = value => createHash('sha256').update(value).digest('hex');
function cases() {
	const cycle = { value: 1 }; cycle.self = cycle;
	const shared = { value: 42 };
	return [
		{ name: 'circular', fields: { cycle } },
		{ name: 'shared', fields: { first: shared, second: shared } },
		{ name: 'primitives', fields: { bigint: 42n, date: new Date('2026-12-04T00:00:00Z'), infinity: Infinity, fn: () => 1, symbol: Symbol('ignored') } },
		{ name: 'utf8-string', fields: { value: '😀'.repeat(9000) } },
		{ name: 'depth', fields: { nested: { a: { b: { c: { d: { e: { f: 42 } } } } } } } },
		{ name: 'array', fields: { items: Array.from({ length: 120 }, (_, i) => i) } },
		{ name: 'object', fields: { data: Object.fromEntries(Array.from({ length: 120 }, (_, i) => [String(i).padStart(3, '0'), i])) } },
		{ name: 'getter', fields: { get broken() { throw new Error('ignored'); } } },
		{ name: 'redaction', fields: { token: 'hidden', nested: { password: 'hidden' } } },
		{ name: 'aggregate', fields: { data: Object.fromEntries(Array.from({ length: 100 }, (_, i) => ['key' + i, '\u0000'.repeat(8192)])) } },
	];
}
function summarize(value) {
	const json = JSON.stringify(value);
	return { sha256: digest(json), bytes: Buffer.byteLength(json) };
}
module.exports = { cases, summarize };
if (require.main === module) {
	const repository = process.argv[2];
	if (!repository) throw new Error('Usage: reference-values.cjs <upstream-git> | --fixtures');
	const source = repository === '--fixtures' ? readFileSync(join(__dirname, 'source/LogNormalizer.ts.txt'), 'utf8') : execFileSync('git', ['-C', repository, 'show', `${commit}:${path}`], { encoding: 'utf8' });
	const exports = {};
	vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, {
		exports, Object, Array, Date, Error, WeakSet, require: name => { if (name !== 'node:buffer') throw new Error(name); return require(name); },
	});
	process.stdout.write(JSON.stringify({ commit, source: { path, sha256: digest(source) }, limits: exports.STANDARD_LOG_NORMALIZATION_LIMITS,
		scope: 'Fixed LogNormalizer.normalizeLogAttributes with host builtins and no server; raw Error serialization excluded',
		cases: cases().map(({ name, fields }) => ({ name, ...summarize(exports.normalizeLogAttributes(fields)) })),
	}, null, 2) + '\n');
}
