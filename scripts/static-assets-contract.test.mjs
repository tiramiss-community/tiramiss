/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectParallelInput } from './parallel-inputs.mjs';

const directory = 'docs/superpowers/compatibility/static-assets/';
const read = path => readFileSync(new URL('../' + path, import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const receiptBytes = read(directory + 'current-evidence.json');
const receipt = JSON.parse(receiptBytes);

test('static delivery observations bind all finite cases and actual frozen inputs', () => {
	assert.equal(sha(receiptBytes), '573de2d96fc6a268e11d8b284e7c41901d94eba5b45d0b9f2c67db979a83ea3b');
	assert.equal(receipt.scope, 'static-assets-554');
	assert.equal(receipt.baseRevision, 'b489f358a065218a8dc443fbce2f9030d1363337');
	assert.equal(receipt.upstreamRevision, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(receipt.nodeVersion, 'v26.4.0');
	assert.equal(receipt.pnpmVersion, '12.9.1');
	assert.equal(receipt.upstreamFullServerMeasured, false);
	assert.equal(receipt.noInputDrift, true);
	assert.deepEqual(receipt.inputsAfter, receipt.inputs);
	assert.equal(Object.keys(receipt.inputs).length, 47);
	for (const [path, digest] of Object.entries(receipt.inputs)) {
		assert.equal(sha(projectParallelInput(path, read(path), digest)), digest, `static asset measured input drift: ${path}`);
	}

	const corpus = JSON.parse(read(directory + 'corpus.json'));
	const observations = JSON.parse(read(directory + 'observations.json'));
	assert.equal(observations.corpusSha256, sha(read(directory + 'corpus.json')));
	assert.equal(observations.upstreamRevision, receipt.upstreamRevision);
	assert.equal(observations.nodeVersion, receipt.nodeVersion);
	assert.equal(observations.cases.length, 187);
	assert.deepEqual(observations.cases.map(row => `${row.mode}:${row.id}`), [
		...corpus.cases.map(row => `built:${row.id}`), ...corpus.proxyCases.map(row => `proxy:${row.id}`),
	]);
	assert.match(observations.observationKind, /literal fixed source registrations.*real listening/);
	assert.deepEqual(observations.transportOverrides, { headersTimeoutMs: 1000 });
	assert.deepEqual(observations.versions, { fastify: '5.12.5', '@fastify/static': '10.1.5', '@fastify/http-proxy': '11.6.4' });
});

test('fixed asset provenance permits only the repository-required SPDX comment transform', () => {
	const manifest = JSON.parse(read(directory + 'asset-inputs.json'));
	assert.equal(manifest.upstreamRevision, receipt.upstreamRevision);
	assert.equal(manifest.files.length, 35);
	const changed = manifest.files.filter(row => row.sourceSha256 !== row.sha256);
	assert.deepEqual(changed.map(row => row.path), ['misc/flush.js']);
	assert.match(changed[0].transform, /SPDX license comment/);
	for (const row of manifest.files) {
		const bytes = read(manifest.destinationRoot + '/' + row.path);
		assert.equal(sha(bytes), row.sha256);
		if (row.path === 'misc/flush.js') {
			assert.equal(sha(bytes.subarray(bytes.indexOf('*/') + 4)), row.sourceSha256);
		}
	}
});

test('static registration projects exact predecessor bytes and leaves unknown drift visible', () => {
	const recordPath = directory + 'compatibility-predecessor.json';
	const descriptor = JSON.parse(read('scripts/compatibility-inputs/static-assets.json'));
	assert.equal(descriptor.path, recordPath);
	assert.equal(sha(read(recordPath)), descriptor.sha256);
	const proof = JSON.parse(read(recordPath));
	assert.equal(proof.baseRevision, receipt.baseRevision);
	assert.deepEqual(Object.keys(proof.files), ['packages/backend-next/src/composition/http-app.ts', 'packages/backend-next/test/unit/composition/http-app.test.ts']);
	for (const [path, binding] of Object.entries(proof.files)) {
		assert.equal(sha(projectParallelInput(path, read(path), binding.previousSha256)), binding.previousSha256);
		const unknown = Buffer.concat([read(path), Buffer.from('\nunknown drift')]);
		assert.equal(projectParallelInput(path, unknown, binding.previousSha256), unknown);
	}
});

test('static measurement receipts require successful source, HTTP, build and typecheck runs', () => {
	assert.deepEqual(receipt.runs.map(row => row.name), ['source', 'unit', 'build', 'typecheck', 'node22']);
	for (const row of receipt.runs) {
		assert.equal(row.exitCode, 0);
		let log;
		try {
			log = readFileSync(row.log);
		} catch (error) {
			if (error.code === 'ENOENT') {
				continue;
			}
			throw error;
		}
		assert.equal(sha(log), row.logSha256);
		if (row.name === 'unit') {
			assert.match(log.toString(), /Tests  212 passed \(212\)/);
		}
		if (row.name === 'node22') {
			assert.match(log.toString(), /Tests  192 passed \(192\)/);
		}
		if (row.name === 'source') {
			assert.match(log.toString(), /static source 187 cases PASS/);
		}
	}
});

test('inventory verifies only the twelve assigned static contracts and eight matching audit rows', () => {
	const catalog = JSON.parse(read('docs/superpowers/compatibility/backend-inventory/contracts.json'));
	const audit = JSON.parse(read('docs/superpowers/compatibility/backend-inventory/audit-items.json'));
	const ids = [
		'http-mount:register fastifyStatic @ServerService.ts:113',
		...Object.entries({ assets: 272, 'client-assets': 265, embed_vite: 226, 'static-assets': 258, tarball: 280, vite: 219 }).map(([prefix, line]) => `http-mount:register fastifyStatic prefix=/${prefix}/ @ClientServerService.ts:${line}`),
		...[291, 295, 373, 383].map(line => `http:packages/backend/src/server/web/ClientServerService.ts:${line}`),
		'responsibility:web-wellknown-nodeinfo:22',
	];
	const selected = catalog.contracts.filter(row => ids.includes(row.id));
	assert.equal(selected.length, 12);
	assert.equal(audit.items.filter(row => ids.includes(row.id)).length, 8);
	for (const row of selected) {
		assert.equal(row.status, 'verified');
		assert.equal(row.domain, 'web');
		assert.match(row.note, /#554.*152 HTTP/);
		assert(row.implementation.includes('packages/backend-next/src/http/static-assets-api.ts'));
		assert(row.verification.includes(directory + 'current-evidence.json'));
	}
	assert.equal(catalog.contracts.find(row => row.id === 'http:packages/backend/src/server/web/ClientServerService.ts:299').evidenceRevision, '397be2c9f3dfb30025f3a97c6fc2efa50d51fccc');
});

test('static inventory metadata restores four exact b489 inventory inputs for parallel receipts', async () => {
	const { projectRecordedChanges } = await import('./parallel-inputs.mjs');
	const recordPath = directory + 'inventory-component.json';
	const descriptor = JSON.parse(read('scripts/compatibility-inputs/static-assets-inventory.json'));
	assert.equal(descriptor.path, recordPath);
	assert.equal(sha(read(recordPath)), descriptor.sha256);
	const component = JSON.parse(read(recordPath));
	assert.equal(component.baseline, receipt.baseRevision);
	assert.equal(Object.keys(component.files).length, 4);
	for (const [path, binding] of Object.entries(component.files)) {
		const current = projectParallelInput(path, read(path), binding.currentSha256);
		assert.equal(sha(current), binding.currentSha256, path);
		const previous = projectRecordedChanges([binding], current, binding.previousSha256);
		assert.equal(sha(previous), binding.previousSha256, path);
		const unknown = Buffer.concat([read(path), Buffer.from('\nunknown drift')]);
		assert.equal(projectParallelInput(path, unknown, binding.previousSha256), unknown);
	}
});


test('Web review renewal preserves the exact initial source corpus and measurements', () => {
	for (const [path, digest] of Object.entries(receipt.history)) {
		assert.equal(sha(read(directory + path)), digest, path);
	}
	const previous = JSON.parse(read(directory + 'history/r1-current-evidence.json'));
	assert.equal(previous.scope, receipt.scope);
	assert.deepEqual(Object.keys(previous.inputs), Object.keys(receipt.inputs));
	const initial = JSON.parse(read(directory + 'history/r1-observations.json'));
	assert.equal(initial.cases.length, 152);
});
