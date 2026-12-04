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
const { IsNull, Not } = require('typeorm');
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
function compile(code) {
	return ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
}
const core = source('packages/backend/src/core/chart/core.ts');
const tick = new Function(compile(`return async function(major, group = null) ${method(core, 'tick')}`))();
const major = {};
for (const series of ['drive', 'notes', 'users']) {
	major[series] = new Function('IsNull', 'Not', compile(`return async function() ${method(source(`packages/backend/src/core/chart/charts/${series}.ts`), 'tickMajor')}`))(IsNull, Not);
}
const driveEvents = [];
await tick.call({ tickMajor: major.drive, claimCurrentLog: () => { driveEvents.push('claim'); throw Error('Drive should not claim'); } }, true);
const processor = source('packages/backend/src/queue/processors/ResyncChartsProcessorService.ts');
const processResync = new Function(compile(`return async function() ${method(processor, 'process')}`))();
const cases = [];
for (const fail of [null, 'drive', 'notes', 'users']) {
	const events = [];
	const context = { logger: { info() { }, succ() { } } };
	for (const series of ['drive', 'notes', 'users']) {
		context[`${series}Chart`] = { async resync() { events.push(series); if (fail === series) {
				throw Error(`${series} failed`);
			} } };
	}
	let error = null;
	try {
		await processResync.call(context);
	} catch (failure) {
		error = failure.message;
	}
	cases.push({ id: `order-${fail ?? 'success'}`, fail, events, error });
}
const counts = [];
for (const series of ['notes', 'users']) {
	for (const values of [[0, 0], [3, 7], [2147483648, 1]]) {
		const predicates = [];
		const repository = { async countBy(where) { predicates.push(where); return values[predicates.length - 1]; } };
		const expected = await major[series].call({ notesRepository: repository, usersRepository: repository });
		counts.push({ id: `${series}-${values.join('-')}`, series, values, predicates: JSON.parse(JSON.stringify(predicates)), expected });
	}
}
const queue = source('packages/backend/src/core/QueueService.ts');
const tree = ts.createSourceFile('queue.ts', queue, ts.ScriptTarget.Latest, true);
const declaration = tree.statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : []).find(node => node.name.getText(tree) === 'REPEATABLE_SYSTEM_JOB_DEF');
const definitions = new Function(compile(`return ${declaration.initializer.getText(tree)}`))();
const schedule = { ...definitions.find(item => item.name === 'resyncCharts'), immediately: false, removeOnComplete: { age: 604800 }, removeOnFail: { age: 604800 } };
const output = JSON.stringify({ upstreamCommit: commit, method: 'Literal Drive/Notes/Users tickMajor, Chart.tick empty path, resync processor and scheduler definition; Repository/logger doubles, no upstream full server/PG', inputs, driveEvents, cases, counts, schedule }, null, 2) + '\n';
const target = new URL('source-observations.json', import.meta.url);
if (process.argv.includes('--write')) {
	writeFileSync(target, output);
} else if (readFileSync(target, 'utf8') !== output) {
	throw Error('Chart resync source observations drift');
}
console.log(`chart-resync source: ${cases.length + counts.length + 2} observations PASS`);
