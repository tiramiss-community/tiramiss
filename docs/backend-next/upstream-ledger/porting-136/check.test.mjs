/*
 * SPDX-FileCopyrightText: tiramiss-community
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkGitExtraction, checkLedger } from '../check.mjs';

const read = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
const extraction = read('extraction.json');
const ledger = read('ledger.json');
const before = read('before.json');
const root = new URL('../../../..', import.meta.url);
const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });

function checkDecision(record) {
	const result = checkLedger(record, extraction);
	assert.deepEqual(result.errors, []);
	assert.deepEqual(record.releaseDecision.blockers, result.blockers);
	assert.equal(record.releaseDecision.target, record.to);
	assert.equal(record.releaseDecision.result, result.blockers.length ? 'BLOCKED' : 'DELTA_PASS');
	assert.equal(record.releaseDecision.productReleaseApproved, result.productReleaseApproved);
	return result;
}

test('all intermediate and final paths match the real fixed upstream range', () => {
	assert.deepEqual(checkGitExtraction(extraction, root), []);
});

test('acceptance pending is blocked and remains as an immutable intermediate record', () => {
	assert.deepEqual(checkDecision(before).blockers, ['P136-001', 'P136-002']);
});

test('completed historical delta is distinct from product release approval', () => {
	assert.deepEqual(checkDecision(ledger).blockers, []);
	assert.equal(ledger.mechanicalSync.pinnedCommit, JSON.parse(git(['show', `${ledger.forkSnapshot}:packages/backend-upstream/upstream-sync.json`])).commit);
});

test('dropping proof prevents already-present implementation from being treated as completed', () => {
	const missing = structuredClone(ledger);
	missing.items[0].verification = [];
	assert.ok(checkLedger(missing, extraction).errors.some(error => error.includes('missing verification')));
});

test('prior unresolved items must survive a completed delta', () => {
	const carried = structuredClone(ledger);
	carried.carryIn = [{ id: 'PRIOR', status: '未評価', source: 'fixture-only previous batch' }];
	assert.ok(checkLedger(carried, extraction).errors.some(error => error.includes('missing carry-in')));
	carried.items.push({ id: 'PRIOR', status: '未評価', commits: [], carriedFrom: 'fixture-only previous batch', contract: 'Unknown impact', impact: 'Awaiting investigation', owner: 'fixture reviewer', next: 'Investigate source and approval' });
	assert.deepEqual(checkLedger(carried, extraction).errors, []);
	assert.deepEqual(checkLedger(carried, extraction).blockers, ['PRIOR']);
});

function clientComment(text) {
	const marker = "request<E extends 'admin/queue/stats'";
	const endpoint = text.indexOf(marker);
	const start = text.lastIndexOf('/**', endpoint);
	const end = text.indexOf('*/', start);
	if (endpoint < 0 || start < 0 || end < start || text.slice(end + 2, endpoint).trim()) {
		return undefined;
	}
	return text.slice(start, endpoint);
}
function pathComment(text) {
	const marker = "'/admin/queue/stats': {";
	const endpoint = text.indexOf(marker);
	const end = text.indexOf('\n    };', endpoint);
	if (endpoint < 0 || end < 0) {
		return undefined;
	}
	const section = text.slice(endpoint, end);
	return section.includes("post: operations['admin___queue___stats'];") ? section : undefined;
}

test('missing endpoint boundaries cannot borrow documentation from a neighboring endpoint', () => {
	assert.equal(clientComment("request<E extends 'admin/queue/stats'"), undefined);
	assert.equal(clientComment("/** preceding endpoint */ request<E extends 'other'>(); request<E extends 'admin/queue/stats'"), undefined);
	assert.equal(pathComment("'/admin/queue/stats': {"), undefined);
	assert.equal(pathComment("'/admin/queue/stats': {\n    };\n'/other': { post: operations['admin___queue___stats'];\n    };"), undefined);
});
const clientSections = [
	{ path: 'packages/misskey-js/src/autogen/apiClientJSDoc.ts', section: clientComment },
	{ path: 'packages/misskey-js/src/autogen/types.ts', section: pathComment },
];
for (const { path, section } of clientSections) {
	test(`generated client declaration before/after and existing fork: ${path}`, () => {
		const old = section(git(['show', `${ledger.from}:${path}`]));
		const updated = section(git(['show', `${ledger.to}:${path}`]));
		const current = section(git(['show', `${ledger.forkSnapshot}:${path}`]));
		assert.ok(old, 'upstream old endpoint section');
		assert.ok(updated, 'upstream new endpoint section');
		assert.ok(current, 'current endpoint section');
		assert.match(old, /Permission\*\*: \*read:admin:emoji\*/);
		assert.match(updated, /Permission\*\*: \*read:admin:queue\*/);
		assert.match(current, /Permission\*\*: \*read:admin:queue\*/);
		assert.doesNotMatch(current, /read:admin:emoji/);
	});
}
