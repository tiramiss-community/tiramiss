/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(new URL('../../../../packages/backend-next/package.json', import.meta.url));
const ts = require('typescript');
const { EntitySchema, Between, LessThan } = require('typeorm');
const commit = '8e07cf085adf7009583d234a208e30436f020e26';
const inputs = [];
function source(path) {
	const text = execFileSync('git', ['show', `${commit}:${path}`], { encoding: 'utf8' });
	inputs.push({ path, sha256: createHash('sha256').update(text).digest('hex') });
	return text;
}
function compile(text) {
	return ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
}
let core = source('packages/backend/src/core/chart/core.ts');
core = core.replace(/^import .*;\n/gm, '').replaceAll('@bindThis', '').replace('export default abstract class Chart', 'abstract class Chart').replace(/export /g, '');
const time = source('packages/backend/src/misc/prelude/time.ts');
const literalDateUTC = time.slice(time.indexOf('export function dateUTC'), time.indexOf('export function isTimeSame')).replace('export ', '');
const dateUTC = new Function(compile(literalDateUTC) + '\nreturn dateUTC;')();
const interval = span => span === 'day' ? 86400000 : span === 'hour' ? 3600000 : 1;
const shifted = (date, value, span = 'ms') => new Date(date.getTime() + value * interval(span));
const now = Date.UTC(2026, 10, 18, 12, 30);
const ClockDate = class extends Date { constructor(...args) { super(...(args.length ? args : [now])); } };
const Chart = new Function('EntitySchema', 'LessThan', 'Between', 'dateUTC', 'isTimeSame', 'isTimeBefore', 'addTime', 'subtractTime', 'nestedProperty', 'miRepository', 'Date', compile(core) + '\nreturn Chart;')(
	EntitySchema, LessThan, Between, dateUTC, (a, b) => a.getTime() === b.getTime(), (a, b) => a < b, shifted, (date, value, span) => shifted(date, -value, span), { set(target, key, value) { const parts = key.split('.'); let node = target; for (const part of parts.slice(0, -1)) { node = node[part] ??= {}; } node[parts.at(-1)] = value; } }, {}, ClockDate,
);
const reads = [];
const endpoints = [];
for (const [series, filename, endpoint] of [['drive', 'drive', 'drive'], ['perUserDrive', 'per-user-drive', 'user/drive']]) {
	const text = source(`packages/backend/src/core/chart/charts/entities/${filename}.ts`);
	const sf = ts.createSourceFile(filename, text, ts.ScriptTarget.Latest, true);
	const declaration = sf.statements.flatMap(n => ts.isVariableStatement(n) ? [...n.declarationList.declarations] : []).find(n => n.name.getText(sf) === 'schema');
	const schema = new Function(compile(`return (${declaration.initializer.getText(sf)});`))();
	const metrics = Object.keys(schema);
	const endpointText = source(`packages/backend/src/server/api/endpoints/charts/${endpoint}.ts`);
	const endpointFile = ts.createSourceFile(endpoint, endpointText, ts.ScriptTarget.Latest, true);
	const declarations = endpointFile.statements.flatMap(n => ts.isVariableStatement(n) ? [...n.declarationList.declarations] : []);
	const paramDef = declarations.find(n => n.name.getText(endpointFile) === 'paramDef');
	endpoints.push({ series, path: `/api/charts/${endpoint}`, paramDef: new Function(compile(`return (${paramDef.initializer.getText(endpointFile)});`))() });
	const endpointCode = endpointText.replace(/^import .*;\n/gm, '').replace('@Injectable()', '').replace('export default class', 'class Api').replace(/export /g, '');
	class Endpoint { constructor(meta, paramDef, handle) { this.handle = handle; } }
	const Api = new Function('Endpoint', 'getJsonSchema', 'schema', compile(endpointCode) + '\nreturn Api;')(Endpoint, () => ({}), schema);
	for (const span of ['hour', 'day']) {
		const step = interval(span);
		const aligned = Math.floor(now / step) * step;
		for (const offset of [null, 0, -1, aligned + step / 2, aligned - step * 6, aligned + step * 6]) {
			for (const limit of [1, 4]) {
				for (const scenario of ['sparse', 'empty', 'older', 'other-group']) {
					const rows = scenario === 'empty' ? [] : [-3, -1, 0].map((diff, i) => ({
						date: (aligned + (diff - (scenario === 'older' ? 10 : 0)) * step) / 1000,
						...(series === 'perUserDrive' ? { group: scenario === 'other-group' ? 'bob' : 'alice' } : {}),
						...Object.fromEntries(metrics.map((key, k) => ['___' + key.replaceAll('.', '_'), 10 * (i + 1) + k])),
					}));
					const repo = {
						extend() { return this; },
						async find({ where = {} } = {}) { return rows.filter(row => (!where.group || row.group === where.group) && (!where.date || (where.date._type === 'between' ? row.date >= where.date._value[0] && row.date <= where.date._value[1] : row.date < where.date._value))).sort((a, b) => b.date - a.date); },
						async findOne(options) { return (await this.find(options))[0] ?? null; },
					};
					const instance = new Chart({ getRepository: () => repo }, async () => () => {}, {}, series, schema, series === 'perUserDrive');
					const api = new Api(instance);
					let observed;
					try { observed = { expected: await api.handle({ span, limit, offset, userId: 'alice' }) }; }
					catch (error) { observed = { expectedError: error.message }; }
					reads.push({ series, span, offset, limit, scenario, now, rows: rows.map(row => ({ date: row.date, group: row.group ?? null, values: Object.fromEntries(metrics.map(key => [key, row['___' + key.replaceAll('.', '_')]])) })), ...observed });
				}
			}
		}
	}
}
const result = { upstreamCommit: commit, method: 'Literal schemas, endpoint constructor callback and Chart.getChart; clock and Repository doubles; no full upstream HTTP/PG server', inputs, endpoints, reads };
const output = JSON.stringify(result, null, 2) + '\n';
const target = new URL('source-observations.json', import.meta.url);
if (process.argv.includes('--write')) { writeFileSync(target, output); }
else if (readFileSync(target, 'utf8') !== output) { throw new Error('Drive chart source observations drift'); }
console.log(`drive-chart source: ${reads.length} reads PASS (${fileURLToPath(target)})`);
