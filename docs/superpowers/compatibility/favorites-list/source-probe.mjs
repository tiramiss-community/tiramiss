/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
const require = createRequire(new URL('../../../../packages/backend-next/package.json', import.meta.url));
const ts = require('typescript');
const revision = '8e07cf085adf7009583d234a208e30436f020e26';
const root = process.env.BACKEND_NEXT_UPSTREAM_PATH ?? new URL('../../../../', import.meta.url).pathname;
const paths = ['packages/backend/src/server/api/endpoints/i/favorites.ts', 'packages/backend/src/core/QueryService.ts', 'packages/backend/src/core/entities/NoteFavoriteEntityService.ts'];
const sources = paths.map(path => execFileSync('git', ['-C', root, 'show', `${revision}:${path}`], { encoding: 'utf8' }));
const trees = sources.map((source, index) => ts.createSourceFile(paths[index], source, ts.ScriptTarget.Latest, true));
const compile = source => vm.runInNewContext(ts.transpile(source, { target: ts.ScriptTarget.ES2022 }));
function method(index, name) {
	const member = trees[index].statements.find(ts.isClassDeclaration).members.find(member => member.name?.getText(trees[index]) === name);
	return compile(`(${index === 1 ? '' : 'async '}function(${member.parameters.map(p => p.getText(trees[index])).join(',')}) ${member.body.getText(trees[index])})`);
}
const pagination = method(1, 'makePaginationQuery');
const pack = method(2, 'pack');
const packMany = method(2, 'packMany');
let endpoint;
let schema;
function visit(node) {
	if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword) {
		const callback = node.arguments[2];
		endpoint = compile(`(async function(${callback.parameters.map(p => p.getText(trees[0])).join(',')}) ${callback.body.getText(trees[0])})`);
	}
	if (ts.isVariableDeclaration(node) && node.name.getText(trees[0]) === 'paramDef') schema = compile(`(${node.initializer.getText(trees[0])})`);
	ts.forEachChild(node, visit);
}
visit(trees[0]);
if (process.argv.includes('--pg')) {
	const input = JSON.parse(readFileSync(0, 'utf8'));
	const { sourceNotesDatabase } = await import('../../../../packages/backend-next/test/helpers/notes-list-source-database.mjs');
	const { database } = await sourceNotesDatabase(input.database);
	const results = [];
	try {
		for (const item of input.cases) {
			const service = {
				pack, packMany,
				idService: { parse: id => ({ date: new Date(input.createdAt[id]) }) },
				noteEntityService: { pack: async (note, viewer) => ({ id: typeof note === 'string' ? note : note.id, viewerId: viewer.id }) },
			};
			results.push(await endpoint.call({
				noteFavoritesRepository: database.getRepository('MiNoteFavorite'),
				queryService: { makePaginationQuery: pagination, idService: { gen: date => input.dateIds[date] } },
				noteFavoriteEntityService: { packMany: (rows, viewer) => packMany.call(service, rows, viewer) },
			}, { limit: 10, ...item.input }, { id: item.userId }));
		}
		process.stdout.write(JSON.stringify(results));
	} finally {
		await database.destroy();
	}
} else {
	const cursors = [{}, { sinceId: 'a' }, { untilId: 'd' }, { sinceId: 'a', untilId: 'd' }, { sinceDate: 10 }, { untilDate: 20 }, { sinceDate: 10, untilDate: 20 }, { sinceDate: 0, untilDate: 0 }, { sinceId: 'a', untilDate: 20 }].map(input => {
		const plan = {};
		const query = { alias: 'favorite', andWhere: (_, values) => { Object.assign(plan, values); return query; }, orderBy: (_, order) => { plan.order = order; return query; } };
		pagination.call({ idService: { gen: date => `date${date}` } }, query, input.sinceId, input.untilId, input.sinceDate, input.untilDate);
		return { input, plan };
	});
	const favorite = { id: 'favorite', noteId: 'note', note: { id: 'note' } };
	const service = { pack, idService: { parse: () => ({ date: new Date(1600000000000) }) }, noteEntityService: { pack: async (note, viewer) => ({ id: note.id ?? note, viewerId: viewer.id }) } };
	const wrapper = await packMany.call(service, [favorite, { ...favorite, note: undefined }], { id: 'viewer' });
	const result = { upstreamRevision: revision, inputs: paths.map((path, index) => ({ path, sha256: createHash('sha256').update(sources[index]).digest('hex') })), scope: 'Literal endpoint, pagination and favorite pack/packMany; Note pack projection double. PG mode uses real TypeORM repository; upstream full server not started.', schema, cursors, wrapper };
	const file = new URL('./observations.json', import.meta.url);
	if (process.argv.includes('--write')) writeFileSync(file, JSON.stringify(result, null, 2) + '\n');
	else assert.deepEqual(JSON.parse(JSON.stringify(result)), JSON.parse(readFileSync(file, 'utf8')));
	console.log(`PASS: ${cursors.length} cursor and ${wrapper.length} wrapper observations`);
}
