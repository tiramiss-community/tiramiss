/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fixturePath, readPrePreviewFixture, validatePreviewFixture, postSaveFixturePath, validatePostSaveIdleFixture } from './url-preview-fixture-evidence.mjs';
import { readPreUrlPreview } from './url-preview-evidence.mjs';
import { readPreAliasKey } from './local-actor-alias-key-evidence.mjs';
const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root));
const sha = value => createHash('sha256').update(value).digest('hex');
const evidencePath = 'docs/superpowers/compatibility/url-preview/fixture-correction-evidence.json';
const predecessorPath = 'docs/superpowers/compatibility/url-preview/fixture-correction-predecessor.json';
const record = () => JSON.parse(read(evidencePath));
test('one measured mock correction projects its exact historical bytes through older readers', () => {
 validatePreviewFixture();
 const previous = validatePreviewFixture(record(), read, () => null);
 assert.deepEqual(Object.keys(previous), [fixturePath]);
 assert.equal(sha(readPrePreviewFixture(fixturePath)), '0e91899d797f7a9e94930966ce4e909f24d6054872ffbfe5ecd176146efd5f78');
 assert.deepEqual(readPreUrlPreview(fixturePath), readPrePreviewFixture(fixturePath));
 assert.deepEqual(readPreAliasKey(fixturePath), readPrePreviewFixture(fixturePath));
 assert.equal(sha(read('docs/superpowers/compatibility/url-preview/current-evidence.json')), 'b62bd5348c84d0c9f8f8e098400782eeca9264d8cfb3cbea03bf08c89252f501');
});
test('current mock input drift rejects directly and through historical readers after bounded projection', () => {
 const actual = read(fixturePath);
 const mutations = [
  Buffer.concat([actual, Buffer.from('\n')]),
  Buffer.from(actual.toString().replace('upsertJobScheduler: schedule', 'upsertJobScheduler: undefined')),
  Buffer.from(JSON.parse(read(predecessorPath)).files[fixturePath]),
 ];
 for (const bytes of mutations) {
  assert.notEqual(sha(bytes), sha(actual));
  const drifted = path => path === fixturePath ? bytes : read(path);
  assert.throws(() => validatePreviewFixture(record(), drifted, () => null), /mock correction measured input drift/);
  assert.throws(() => readPreUrlPreview(fixturePath, undefined, drifted, () => null), /mock correction measured input drift/);
  assert.throws(() => readPreAliasKey(fixturePath, undefined, drifted, () => null), /mock correction measured input drift/);
 }
});
test('receipt/predecessor corruption and failed or incomplete measurements reject offline', () => {
 for (const path of [evidencePath, predecessorPath]) assert.throws(() => readPrePreviewFixture(fixturePath, undefined, p => p === path ? Buffer.from('{}') : read(p), () => null), /seal/);
 for (const mutate of [v => { v.noInputDrift = false; }, v => { v.runs[1].exitCode = 1; }, v => { v.runs[1].passed--; }, v => { v.inputsAfter = {}; }]) {
  const value = record(); mutate(value);
  assert.throws(() => validatePreviewFixture(value, read, () => null), /receipt seal/);
 }
});
test('available actual logs and receipt reject corruption; explicit offline mode stays strict', () => {
 for (const run of record().runs) assert.throws(() => validatePreviewFixture(record(), read, p => p === run.log ? Buffer.from('forged PASS') : null), /actual log drift/);
 assert.throws(() => validatePreviewFixture(record(), read, p => p.endsWith('fixture-correction-receipt.json') ? Buffer.from('{}') : null), /actual receipt drift/);
 assert.doesNotThrow(() => validatePreviewFixture(record(), read, () => null));
});
test('one-file leaf uses only builtins and sealed input projections, launches no subprocess and passes outside paths through', () => {
 const source = read('scripts/url-preview-fixture-evidence.mjs').toString();
 assert([...source.matchAll(/from ['"]([^'"]+)['"]/g)].every(m => m[1].startsWith('node:') || m[1] === './parallel-inputs.mjs'));
 assert(!/execFile|spawn|import\(/.test(source));
 assert.equal(readPrePreviewFixture('unrelated', 'utf8', () => Buffer.from('live'), () => null), 'live');
});


test('post-save idle correction restores one historical fixture through the terminal reader', () => {
 const previous = validatePostSaveIdleFixture(undefined, read, () => null);
 assert.equal(sha(previous), '4e529c8dd7508a5a862cdb7f3c0c820a5fda093dfc52da050c92200382a9c42b');
 assert.equal(readPrePreviewFixture(postSaveFixturePath, 'utf8', read, () => null), previous);
 assert.equal(readPreAliasKey(postSaveFixturePath, 'utf8', read), previous);
});
test('post-save idle correction rejects changed fixture, production, receipt and historical bytes', () => {
 const receiptPath = 'docs/superpowers/compatibility/actor-emoji-cache/post-save-idle-fixture-evidence.json';
 const value = JSON.parse(read(receiptPath));
 for (const path of Object.keys(value.inputs)) {
  const changed = file => file === path ? Buffer.concat([read(file), Buffer.from('\n')]) : read(file);
  assert.throws(() => validatePostSaveIdleFixture(undefined, changed, () => null), /measured input drift/);
 }
 const previous = validatePostSaveIdleFixture(undefined, read, () => null);
 assert.throws(() => validatePostSaveIdleFixture(undefined, path => path === postSaveFixturePath ? Buffer.from(previous) : read(path), () => null), /measured input drift/);
 assert.throws(() => validatePostSaveIdleFixture(undefined, path => path === receiptPath ? Buffer.from('{}') : read(path), () => null), /seal/);
 for (const run of [...value.runs, value.failedCi, value.mutant]) assert.throws(() => validatePostSaveIdleFixture(undefined, read, path => path === run.log ? Buffer.from('forged') : null), /actual log drift/);
});
