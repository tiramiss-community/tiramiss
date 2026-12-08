/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const ts = require('../../../../packages/backend-next/node_modules/typescript');
const commit = '8e07cf085adf7009583d234a208e30436f020e26';
const path = 'packages/backend/src/boot/process-error-handler.ts';
const repository = process.argv[2];
if (!repository) throw new Error('Usage: reference-process-errors.cjs <upstream-git> | --fixtures');
const source = repository === '--fixtures' ? readFileSync(join(__dirname, 'source/process-error-handler.ts.txt'), 'utf8') : execFileSync('git', ['-C', repository, 'show', `${commit}:${path}`], { encoding: 'utf8' });
const exported = {};
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, { exports: exported });
const normalizerPath = 'packages/backend/src/logging/LogNormalizer.ts';
const normalizerSource = repository === '--fixtures' ? readFileSync(join(__dirname, '../logging-values/source/LogNormalizer.ts.txt'), 'utf8') : execFileSync('git', ['-C', repository, 'show', `${commit}:${normalizerPath}`], { encoding: 'utf8' });
const normalizer = {};
vm.runInNewContext(ts.transpileModule(normalizerSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, { exports: normalizer, require: name => { if (name !== 'node:buffer') throw new Error(name); return require(name); } });
const redaction = ['password', 'passwd', 'passphrase', 'token', 'secret', 'authorization', 'cookie', 'apikey', 'privatekey', 'credential', 'captcha', 'hcaptcharesponse', 'grecaptcharesponse', 'turnstileresponse', 'mcaptcharesponse', 'testcaptcharesponse', 'i', 'id', 'reason', 'message'].flatMap(key => [key, key.toUpperCase(), key.split('').join('-'), key.split('').join('_'), key.split('').join('.'), key.split('').join(' ')]).map(key => ({ key, redacted: normalizer.defaultLogRedactor([], key) }));
const cases = [];
for (const quiet of [false, true]) {
 for (const loggerThrows of [false, true]) {
  const events = new EventEmitter();
  const writes = [];
  exported.installProcessErrorHandlers({ process: events, quiet, logger: { write(input) { writes.push({ level: input.level, event: input.eventName, originalError: input.error === reason }); if (loggerThrows) throw new Error('sink'); } } });
  const reason = { reason: 'failed' };
  for (const event of ['unhandledRejection', 'uncaughtException']) events.emit(event, reason);
  cases.push({ quiet, loggerThrows, rejectionListeners: events.listenerCount('unhandledRejection'), exceptionListeners: events.listenerCount('uncaughtException'), writes });
 }
}
process.stdout.write(JSON.stringify({ commit, source: { path, sha256: createHash('sha256').update(source).digest('hex') }, scope: 'Actual fixed source with EventEmitter and logger double, plus actual default key redactor; no server or raw Error serialization', normalizerSource: { path: normalizerPath, sha256: createHash('sha256').update(normalizerSource).digest('hex') }, redaction, cases }, null, 2) + '\n');
