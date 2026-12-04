/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectParallelInput } from './parallel-inputs.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const directory = 'docs/superpowers/compatibility/browser-control/';

test('browser-control comparisons retain their fixed source fixtures and bounded scope', () => {
	const receipt = JSON.parse(read(directory + 'verification.json'));
	assert.equal(receipt.upstreamRevision, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(receipt.upstreamFullApplicationMeasured, false);
	assert.equal(receipt.sourceHttpCases, 96);
	for (const [path, expected] of Object.entries(receipt.inputs)) {
		assert.equal(sha(projectParallelInput(path, read(path), expected)), expected, path);
	}
	const fixture = 'packages/backend-next/test/fixtures/browser-control/';
	const manifest = JSON.parse(read(fixture + 'manifest.json'));
	assert.equal(manifest.revision, receipt.upstreamRevision);
	for (const [name, entry] of Object.entries(manifest.files)) {
		assert.equal(sha(read(`${fixture}${name}.ts.txt`)), entry.sha256);
	}
});

test('browser-control shared edits preserve exact historical inputs', () => {
	const record = JSON.parse(read(directory + 'predecessor.json'));
	for (const [path, binding] of Object.entries(record.files)) {
		assert.equal(sha(projectParallelInput(path, read(path), binding.previousSha256)), binding.previousSha256, path);
	}
});

test('listening browser comparisons run in the mandatory integration lane', () => {
	const receipt = JSON.parse(read(directory + 'test-placement-verification.json'));
	assert.equal(receipt.sourceHttpCases, 96);
	assert.deepEqual(receipt.checks.map(check => [check.kind, check.status, check.passed]), [['unit', 'PASS', 31], ['integration', 'PASS', 96], ['typecheck', 'PASS', undefined]]);
	for (const [path, expected] of Object.entries(receipt.inputs)) {
		assert.equal(sha(projectParallelInput(path, read(path), expected)), expected, path);
	}
	assert.match(read('packages/backend-next/vitest.integration.config.ts').toString(), /test\/integration\/\*\*\/\*\.test\.ts/);
	assert.match(read('.github/workflows/test-backend-next.yml').toString(), /run: pnpm --filter backend-next test:integration/);
	assert.doesNotMatch(read('packages/backend-next/test/unit/composition/http-app.test.ts').toString(), /listenHttp|source\.listen/);
});
