/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join, basename } = require('node:path');
const vm = require('node:vm');
const ts = require('../../../../packages/backend-next/node_modules/typescript');

const repository = process.argv[2];
if (!repository) throw new Error('Usage: node reference-formats.cjs /path/to/upstream-git | --fixtures');
const commit = '8e07cf085adf7009583d234a208e30436f020e26';
const paths = [...['logging-runtime.ts', 'JsonConsoleBackend.ts', 'PrettyConsoleBackend.ts', 'types.ts'].map(name => `packages/backend/src/logging/${name}`), 'packages/backend/src/env.ts'];
const sources = Object.fromEntries(paths.map(path => [path, repository === '--fixtures'
	? readFileSync(join(__dirname, 'source', basename(path) + '.txt'), 'utf8')
	: execFileSync('git', ['-C', repository, 'show', `${commit}:${path}`], { encoding: 'utf8' })]));
let showTime = false;
const chalk = new Proxy(value => value, { get: (_target, key) => key === 'rgb' ? () => chalk : chalk });
const imports = {
	chalk: { __esModule: true, default: chalk }, 'color-convert': { __esModule: true, default: { keyword: { rgb: () => [0, 0, 0] } } },
	'date-fns': { format: date => [date.getHours(), date.getMinutes(), date.getSeconds()].map(part => String(part).padStart(2, '0')).join(':') },
	'@/env.js': { envOption: { get withLogTime() { return showTime; } } },
};
function execute(path) {
	const exports = {};
	const output = ts.transpileModule(sources[path], { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
	vm.runInNewContext(output, { exports, require: name => {
		if (!(name in imports)) throw new Error(`Unexpected dependency: ${name}`);
		return imports[name];
	}, console, process });
	return exports;
}
for (const name of ['JsonConsoleBackend', 'PrettyConsoleBackend']) {
	imports[`./${name}.js`] = execute(`packages/backend/src/logging/${name}.ts`);
}
class LogManager {
	constructor(backend) { this.backend = backend; }
	configure() { return []; }
	setBackend(backend) { this.backend = backend; }
}
imports['./LogManager.js'] = { LogManager };
imports['./BootstrapConsoleBackend.js'] = { BootstrapConsoleBackend: class {} };
const runtime = execute('packages/backend/src/logging/logging-runtime.ts');
const selections = [undefined, null, 'pretty', 'json', 'xml', false, 4, [], {}].map(format => {
	try {
		runtime.configureLogging({ format });
		return { input: format === undefined ? '__undefined' : format, backend: runtime.logManager.backend.constructor.name };
	} catch (error) {
		return { input: format, error: error.message };
	}
});
const record = { timestamp: '2026-12-03T03:04:05.000Z', level: 'info', message: 'process.ready', loggerName: 'http', context: [{ name: 'http' }], eventName: 'process.ready', processId: 42, isPrimary: false, workerId: 42 };
const pretty = [];
for (const level of ['debug', 'info', 'warn', 'error']) {
	for (const withLogTime of [false, true]) {
		showTime = withLogTime;
		new imports['./PrettyConsoleBackend.js'].PrettyConsoleBackend({ output: (...args) => pretty.push({ level, withLogTime, prefix: args[0] }) }).write({ ...record, level });
	}
}
const json = [];
new imports['./JsonConsoleBackend.js'].JsonConsoleBackend({ output: line => json.push(JSON.parse(line)) }).write(record);
process.stdout.write(`${JSON.stringify({ commit, scope: 'literal fixed runtime/backend methods with explicit LogManager, color, date and env doubles; not full upstream startup', sources: Object.fromEntries(Object.entries(sources).map(([path, source]) => [path, createHash('sha256').update(source).digest('hex')])), selections, pretty, json }, null, 2)}\n`);
