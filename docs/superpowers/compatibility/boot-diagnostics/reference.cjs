/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
const { readFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const vm = require('node:vm');
const ts = require('../../../../packages/backend-next/node_modules/typescript');
const commit = '8e07cf085adf7009583d234a208e30436f020e26';
const sources = Object.fromEntries(['boot/master.ts', 'misc/show-machine-info.ts'].map(path => [path, process.argv[2] && process.argv[2] !== '--fixtures'
	? execFileSync('git', ['-C', process.argv[2], 'show', `${commit}:packages/backend/src/${path}`], { encoding: 'utf8' })
	: readFileSync(`${__dirname}/source/${path.split('/').pop()}.txt`, 'utf8')]));
const master = ts.createSourceFile('master.ts', sources['boot/master.ts'], ts.ScriptTarget.Latest, true);
const names = ['showEnvironment', 'showNodejsVersion'];
const methods = master.statements.filter(node => ts.isFunctionDeclaration(node) && names.includes(node.name?.text)).map(node => node.getText(master));
if (methods.length !== names.length) throw new Error('Missing pinned method');
const machine = ts.createSourceFile('machine.ts', sources['misc/show-machine-info.ts'], ts.ScriptTarget.Latest, true);
methods.push(machine.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'showMachineInfo').getText(machine).replace('export ', ''));
async function observe(environment) {
	const records = [];
	const logger = domain => ({ createSubLogger: name => logger(`${domain}.${name}`), ...Object.fromEntries(['info', 'warn', 'debug'].map(level => [level, message => records.push({ domain, level, message })])) });
	const code = ts.transpileModule(methods.join('\n') + '\nasync function run() { showEnvironment(); await showMachineInfo(bootLogger); showNodejsVersion(); }', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
	const context = { process: { env: environment, platform: 'linux', arch: 'x64', version: 'v24.17.0' }, os: { hostname: () => 'machine-578', cpus: () => [{}, {}], totalmem: () => 8 * 1024 ** 3, freemem: () => 3.25 * 1024 ** 3 }, bootLogger: logger('core.boot') };
	await vm.runInNewContext(code + '\nrun()', context);
	return { environment: environment.NODE_ENV ?? null, records };
}
(async () => process.stdout.write(JSON.stringify({ commit, scope: 'literal pinned boot environment/node and machine functions; explicit logger, process and OS doubles; not upstream full boot', sources: Object.fromEntries(Object.entries(sources).map(([path, source]) => [path, createHash('sha256').update(source).digest('hex')])), cases: await Promise.all([{}, { NODE_ENV: '' }, { NODE_ENV: 'development' }, { NODE_ENV: 'production' }, { NODE_ENV: 'test' }].map(observe)) }, null, 2) + '\n'))();
