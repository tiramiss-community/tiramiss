/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
const require = createRequire(new URL('../../../../packages/backend-next/package.json', import.meta.url));
const ts = require('typescript');
const pin = '8e07cf085adf7009583d234a208e30436f020e26';
const root = new URL('../../../../', import.meta.url);
const sources = [];
const observations = [];
const system = { hostname: () => 'fixed-machine', platform: () => 'linux', cpus: () => [{ model: 'fixed-cpu' }, { model: 'fixed-cpu' }] };
const si = { mem: async () => ({ total: 8589934592 }), fsSize: async () => [{ size: 123456789, used: 654321 }], networkInterfaceDefault: async () => 'eth-fixed' };
for (const endpoint of ['get-index-stats', 'get-table-stats', 'server-info']) {
	const path = `packages/backend/src/server/api/endpoints/admin/${endpoint}.ts`;
	const bytes = execFileSync('git', ['show', `${pin}:${path}`], { cwd: root });
	const source = ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
	const cls = source.statements.find(ts.isClassDeclaration);
	const constructor = cls.members.find(ts.isConstructorDeclaration);
	const callback = constructor.body.statements.find(s => ts.isExpressionStatement(s) && s.expression.expression?.kind === ts.SyntaxKind.SuperKeyword).expression.arguments[2];
	const text = callback.getText(source).replace("await import('systeminformation')", 'await Promise.resolve(systemInfo)' );
	sources.push({ path, callback: text, blob: execFileSync('git', ['rev-parse', `${pin}:${path}`], { cwd: root }).toString().trim(), sha256: createHash('sha256').update(bytes).digest('hex') });
	for (const mode of endpoint === 'server-info' ? ['normal', 'missing-redis-version', 'empty-fs', 'empty-cpus', 'system-error', 'redis-error', 'db-error'] : ['normal', 'empty', 'db-error']) {
		const queries = [];
		const indexes = [{ schemaname: 'public', tablename: 'note', indexname: 'IDX_note', tablespace: null, indexdef: 'CREATE INDEX "IDX_note" ON public.note USING btree (id)' }];
		const rows = [{ table: 'note', count: '-1', size: '32768' }, { table: 'user', count: '12.8', size: '65536' }];
		const deps = { db: { query: async sql => { queries.push(sql); if (mode === 'db-error') { throw new Error('permission denied'); } return endpoint === 'server-info' ? [{ server_version: '18.0' }] : mode === 'empty' ? [] : endpoint === 'get-index-stats' ? indexes : rows; } }, redisClient: { info: async () => { if (mode === 'redis-error') { throw new Error('redis unavailable'); } return mode === 'missing-redis-version' ? '# Server\r\n' : '# Server\r\nredis_version:8.0.0\r\n'; } } };
		const context = { deps, os: { ...system, ...(mode === 'empty-cpus' ? { cpus: () => [] } : {}) }, process: { version: 'v26.fixed' }, systemInfo: { ...si, ...(mode === 'empty-fs' ? { fsSize: async () => [] } : {}), ...(mode === 'system-error' ? { mem: async () => { throw new Error('system unavailable'); } } : {}) } };
		const run = vm.runInNewContext(ts.transpile(`(function () { return ${text}; }).call(deps)`, { target: ts.ScriptTarget.ES2022 }), context);
		try { observations.push({ endpoint, mode, queries, result: JSON.parse(JSON.stringify(await run())) }); }
		catch (error) { observations.push({ endpoint, mode, queries, error: { name: error.name, message: error.message } }); }
	}
}
writeFileSync(new URL('./observations.json', import.meta.url), JSON.stringify({ upstreamCommit: pin, layer: 'literal endpoint callback with fixed OS/systeminformation and DB/Redis doubles', sources, observations }, null, 2) + '\n');
console.log(`admin-stats source: ${observations.length} cases`);
