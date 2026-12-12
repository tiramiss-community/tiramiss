/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { sourceNotesDatabase } from '../../../../packages/backend-next/test/helpers/notes-list-source-database.mjs';

const root = new URL('../../../../', import.meta.url);
const require = createRequire(new URL('packages/backend-next/package.json', root));
const ts = require('typescript');
const { Ajv } = require('ajv');
const { EntityNotFoundError, In } = require('typeorm');
const revision = '8e07cf085adf7009583d234a208e30436f020e26';
const inputs = {};

function source(path) {
	const bytes = execFileSync('git', ['show', `${revision}:${path}`], { cwd: root });
	inputs[path] = createHash('sha256').update(bytes).digest('hex');
	return ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
}

function compile(code, bindings = {}) {
	return vm.runInNewContext(ts.transpile(code, { target: ts.ScriptTarget.ES2022 }), bindings);
}

function members(tree) {
	return tree.statements.find(ts.isClassDeclaration).members;
}

function callable(tree, name, bindings = {}, async = true) {
	const method = members(tree).find(node => node.name?.getText(tree) === name);
	return compile(`(${async ? 'async ' : ''}function(${method.parameters.map(node => node.getText(tree)).join(',')}) ${method.body.getText(tree)})`, bindings);
}

const apiErrorSource = source('packages/backend/src/server/api/error.ts');
const ApiError = compile(`(${apiErrorSource.statements.find(ts.isClassDeclaration).getText(apiErrorSource).replace('export ', '')})`);
const endpointBase = source('packages/backend/src/server/api/endpoint-base.ts');
const ajv = new Ajv({ useDefaults: true });
ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);
const Endpoint = compile(`(class { ${members(endpointBase).find(ts.isConstructorDeclaration).getText(endpointBase)} })`, { ajv, ApiError });

const endpointSource = source('packages/backend/src/server/api/endpoints/notes/drafts/list.ts');
const declarations = endpointSource.statements.filter(ts.isVariableStatement).flatMap(node => [...node.declarationList.declarations]);
const readInitializer = name => compile(`(${declarations.find(node => node.name.getText(endpointSource) === name).initializer.getText(endpointSource)})`);
const meta = readInitializer('meta');
const params = readInitializer('paramDef');
const endpointCtor = members(endpointSource).find(ts.isConstructorDeclaration);
const callback = endpointCtor.body.statements.find(node => ts.isExpressionStatement(node) && node.expression.expression.kind === ts.SyntaxKind.SuperKeyword).expression.arguments[2];
const endpointCallback = compile(`(function() { return ${callback.getText(endpointSource)}; })`);

const callSource = source('packages/backend/src/server/api/ApiCallService.ts');
const apiMethod = name => members(callSource).find(node => node.name?.getText(callSource) === name).getText(callSource).replace('@bindThis', '');
const ApiCall = compile(`(class {
	${['call', 'send', '#onExecError', '#sendApiError'].map(apiMethod).join('\n')}
	sendError(reply, error) { this.#sendApiError(reply, error); }
})`, { ApiError });

const querySource = source('packages/backend/src/core/QueryService.ts');
const makePaginationQuery = callable(querySource, 'makePaginationQuery', {}, false);
const idSource = source('packages/backend/src/misc/id/aidx.ts');
const idDeclarations = idSource.statements.filter(node =>
	(ts.isVariableStatement(node) && [...node.declarationList.declarations].some(declaration => declaration.name.getText(idSource) !== 'aidxRegExp'))
	|| (ts.isFunctionDeclaration(node) && ['getTime', 'getNoise', 'genAidx', 'parseAidx'].includes(node.name.text)),
);
const idCodec = compile(`(() => {
	${idDeclarations.map(node => node.getText(idSource).replace(/^export /, '')).join('\n')}
	return { gen: genAidx, parse: parseAidx };
})()`, { customAlphabet: () => () => '0000' });

const packSource = source('packages/backend/src/core/entities/NoteDraftEntityService.ts');
const packBindings = {
	EntityNotFoundError,
	async awaitAll(record) {
		return Object.fromEntries(await Promise.all(Object.entries(record).map(async ([key, value]) => [key, await value])));
	},
};
const packers = Object.fromEntries(['packMany', 'pack', 'packAttachedFiles'].map(name => [name, callable(packSource, name, packBindings)]));

if (process.argv.includes('--manifest')) {
	console.log(JSON.stringify({ revision, inputs }, null, 2));
} else {
	const { config, cases } = JSON.parse(readFileSync(0, 'utf8'));
	const { database: db, notesRepository: notes } = await sourceNotesDatabase(config);
	try {
		const files = db.getRepository('MiDriveFile');
		const packUser = async id => ({ id });
		const packFileMap = async ids => new Map((await files.findBy({ id: In(ids) })).map(({ id, userId }) => [id, { id, userId }]));
		const noteDraftEntityService = {
			...packers,
			idService: idCodec,
			channelsRepository: db.getRepository('MiChannel'),
			userEntityService: { pack: packUser, packMany: ids => Promise.all(ids.map(packUser)) },
			driveFileEntityService: { packManyByIdsMap: packFileMap },
			noteEntityService: {
				async pack(id, _viewer, { detail }) {
					const { clippedCount } = await notes.findOneByOrFail({ id });
					return { id, ...(detail ? { clippedCount } : {}) };
				},
			},
		};
		const { exec } = new Endpoint(meta, params, endpointCallback.call({
			noteDraftsRepository: db.getRepository('MiNoteDraft'),
			queryService: { makePaginationQuery, idService: idCodec },
			noteDraftEntityService,
		}));
		const endpoint = { name: 'notes/drafts/list', meta, params, exec };
		const api = new ApiCall();
		const results = [];
		for (const { input, actor, permission } of cases) {
			try {
				const body = await api.call(endpoint, actor, permission ? { permission } : null, input, null, { method: 'POST', headers: {} });
				results.push({ status: 200, body });
			} catch (error) {
				assert(error instanceof ApiError, error.stack);
				const result = { headers: {} };
				const reply = {
					header(name, value) { result.headers[name.toLowerCase()] = value; },
					code(status) { result.status = status; },
					send(body) { result.body = body; },
				};
				api.sendError(reply, error);
				results.push(result);
			}
		}
		process.stdout.write(JSON.stringify({ revision, inputs, results }));
	} finally {
		await db.destroy();
	}
}
