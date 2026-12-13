/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { projectParallelInput } from './parallel-inputs.mjs';

const directory = 'docs/superpowers/compatibility/account-email/';
const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root));
const json = path => JSON.parse(read(path));
const digest = input => createHash('sha256').update(input).digest('hex');

test('mail comparisons cover the measured corpus and fixed sources', () => {
	const corpus = json(directory + 'corpus.json');
	const observations = json(directory + 'observations.json');
	const verification = json(directory + 'verification.json');
	assert.equal(observations.revision, verification.sourceRevision);
	assert.equal(corpus.validation.length, verification.runs.fixedValidationHttp);
	assert.equal(corpus.smtp.length, verification.runs.fixedSmtp);
	for (const kind of ['validation', 'smtp']) {
		const ids = corpus[kind].map(row => row.id);
		assert.equal(new Set(ids).size, ids.length);
		assert.deepEqual(observations[kind].map(row => row.id), ids);
	}
	for (const [path, hash] of Object.entries(observations.sourceHashes)) {
		const upstream = process.env.BACKEND_NEXT_UPSTREAM_PATH ?? fileURLToPath(root);
		const value = execFileSync('git', ['-C', upstream, 'show', `${observations.revision}:packages/backend/src/${path}`]);
		assert.equal(digest(value), hash, path);
	}

	const diagnosticCases = observations.validation.filter(row => row.diagnosticFields.length > 0);
	assert.deepEqual(diagnosticCases.map(row => row.id), ['verify-non-2xx', 'verify-invalid-json', 'verify-disconnected']);
	for (const { body, diagnosticFields } of diagnosticCases) {
		assert.deepEqual(diagnosticFields, ['code', 'id', 'message']);
		assert.equal(body.error.info, undefined);
	}
	assert.ok(Object.hasOwn(observations.sourceHashes, 'server/api/ApiCallService.ts'));

	const smtp = new Map(observations.smtp.map(row => [row.id, row]));
	assert.deepEqual(smtp.get('disabled').events, []);
	assert.equal(smtp.get('http-connect-auth').result, 'fulfilled');
	assert.ok(smtp.get('http-connect-auth').events.some(event => event.proxy === 'CONNECT'));
	assert.ok(smtp.get('auth-starttls-logo-first').events.some(event => event.starttls));
	assert.ok(smtp.get('auth-starttls-logo-first').events.some(event => event.sanitized));
	assert.equal(smtp.get('recipient-rejection').responseCode, 550);
	assert.deepEqual(
		observations.callers.reduce((counts, { usage }) => ({ ...counts, [usage]: (counts[usage] ?? 0) + 1 }), {}),
		{ awaited: 1, returned: 1, detached: 7 },
	);
});

test('mail receipt binds measured files and scoped inventory contracts', () => {
	const verification = json(directory + 'verification.json');
	for (const [path, expected] of Object.entries(verification.inputs)) {
		assert.equal(digest(projectParallelInput(path, read(path), expected)), expected, path);
	}
	const { contracts } = json('docs/superpowers/compatibility/backend-inventory/contracts.json');
	const byId = new Map(contracts.map(row => [row.id, row]));
	for (const status of ['verified', 'partial']) {
		for (const id of verification[`${status}Ids`]) {
			const contract = byId.get(id);
			assert.equal(contract.status, status, id);
			assert.equal(contract.evidenceRevision, verification.implementationRevision, id);
		}
	}
});
