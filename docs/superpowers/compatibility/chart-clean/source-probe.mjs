/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
const require = createRequire(new URL('../../../../packages/backend-next/package.json', import.meta.url));
const ts = require('typescript');
const commit = '8e07cf085adf7009583d234a208e30436f020e26';
const inputs = [];
function source(path) {
	const code = execFileSync('git', ['show', `${commit}:${path}`], { encoding: 'utf8' });
	inputs.push({ path, sha256: createHash('sha256').update(code).digest('hex') });
	return code;
}
function method(code, name) {
	const file = ts.createSourceFile('source.ts', code, ts.ScriptTarget.Latest, true);
	return file.statements.find(ts.isClassDeclaration).members.find(member => member.name?.getText(file) === name).body.getText(file);
}
function initializer(code, name) {
	const tree = ts.createSourceFile('source.ts', code, ts.ScriptTarget.Latest, true);
	return tree.statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : []).find(node => node.name.getText(tree) === name).initializer.getText(tree);
}
function compile(code) {
	return ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
}
const core = source('packages/backend/src/core/chart/core.ts');
const now = Date.UTC(2026, 11, 4, 23, 59, 43, 789);
const clean = new Function('dateUTC', 'Chart', 'UNIQUE_TEMP_COLUMN_PREFIX', 'COLUMN_DELIMITER', compile(`return async function() ${method(core, 'clean')}`))(
	parts => new Date(Date.UTC(...parts)), { getCurrentDate: () => [2026, 11, 4, 23, 59, 43, 789], dateToTimestamp: date => Math.floor(date.getTime() / 1000) }, 'unique_temp___', '_');
const names = ['federation', 'notes', 'users', 'active-users', 'instance', 'per-user-notes', 'per-user-pv', 'drive', 'per-user-reactions', 'per-user-following', 'per-user-drive', 'ap-request'];
const series = [];
for (const name of names) {
	const entity = source(`packages/backend/src/core/chart/charts/entities/${name}.ts`);
	const schema = new Function(compile(`return ${initializer(entity, 'schema')}`))();
	const calls = [];
	function repository(span) {
		return { createQueryBuilder() {
			const call = { span };
			return { update() { return this; }, set(columns) { call.columns = columns; return this; }, where(sql, values) { call.gt = values.gt; return this; }, andWhere(sql, values) { call.lt = values.lt; return this; }, async execute() { calls.push(call); } };
		} };
	}
	await clean.call({ schema, repositoryForHour: repository('hour'), repositoryForDay: repository('day') });
	series.push({ name: name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()), entityName: new Function(compile(`return ${initializer(entity, 'name')}`))(), metrics: Object.entries(schema).filter(([, definition]) => definition.uniqueIncrement).map(([metric]) => metric), calls });
}
const processor = source('packages/backend/src/queue/processors/CleanChartsProcessorService.ts');
const processClean = new Function(compile(`return async function() ${method(processor, 'process')}`))();
const cases = [];
for (const fail of [null, ...series.map(item => item.name)]) {
	const events = [];
	const context = { logger: { info() {}, succ() {} } };
	for (const { name } of series) {
		context[`${name}Chart`] = { async clean() { events.push(name); if (fail === name) { throw Error(`${name} failed`); } } };
	}
	let error = null;
	try { await processClean.call(context); } catch (failure) { error = failure.message; }
	cases.push({ fail, events, error });
}
const queue = source('packages/backend/src/core/QueueService.ts');
const definitions = new Function(compile(`return ${initializer(queue, 'REPEATABLE_SYSTEM_JOB_DEF')}`))();
const schedule = { ...definitions.find(item => item.name === 'cleanCharts'), immediately: false, removeOnComplete: { age: 604800 }, removeOnFail: { age: 604800 } };
const output = JSON.stringify({ upstreamCommit: commit, method: 'Literal Chart.clean, 12 schemas, clean processor and scheduler; repository/logger/time doubles, no upstream server/PG', now, inputs, series, cases, schedule }, null, 2) + '\n';
const target = new URL('source-observations.json', import.meta.url);
if (process.argv.includes('--write')) { writeFileSync(target, output); } else if (readFileSync(target, 'utf8') !== output) { throw Error('Chart cleanup source observations drift'); }
console.log(`chart-clean source: ${series.length + cases.length + 1} observations PASS`);
