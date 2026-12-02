/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { Feed } from 'feed';
import { parse as mfmParse } from 'mfm-js';
import { In, IsNull } from 'typeorm';
import ts from 'typescript';
import { MiDriveFile, MiNote, MiUser, MiUserProfile } from 'backend-upstream/entities';
import type { DataSource } from 'typeorm';

const directory = new URL('../fixtures/user-feeds/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.json', directory), 'utf8'));
assert.equal(manifest.revision, '8e07cf085adf7009583d234a208e30436f020e26');
const sources = Object.fromEntries(Object.entries(manifest.files as Record<string, { sha256: string }>).map(([name, record]) => {
	const text = readFileSync(new URL(`${name}.ts.txt`, directory), 'utf8');
	assert.equal(createHash('sha256').update(text).digest('hex'), record.sha256);
	return [name, text];
}));
export function pinnedFeedErrorPage(code: string | undefined, id: string): string {
	const require = createRequire(import.meta.url);
	const exports: Record<string, any> = {};
	const common = compile(sources['view-common'].replace(/^import .*\n/gm, '').replaceAll('export ', ''), {}, 'comment');
	const javascript = ts.transpileModule(sources.error.replace(/^import .*\n/gm, ''), {
		fileName: 'error.tsx', compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, jsxImportSource: '@kitajs/html' },
	}).outputText;
	new Function('require', 'exports', 'comment', javascript)(require, exports, common);
	return exports.ErrorPage({ code, id });
}

function method(file: string, className: string, name: string) {
	const ast = ts.createSourceFile(file, sources[file], ts.ScriptTarget.Latest, true);
	const owner = ast.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === className) as ts.ClassDeclaration;
	const member = owner.members.find(node => node.name?.getText(ast) === name);
	assert.ok(member);
	return member.getText(ast).replaceAll('@bindThis', '');
}

function compile(code: string, bindings: Record<string, unknown>, expression: string): any {
	const javascript = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
	return new Function(...Object.keys(bindings), `${javascript}\nreturn ${expression};`)(...Object.values(bindings));
}

function declaration(file: string, names: string[]) {
	const ast = ts.createSourceFile(file, sources[file], ts.ScriptTarget.Latest, true);
	return ast.statements.filter(node => ts.isFunctionDeclaration(node) && names.includes(node.name?.text ?? '')).map(node => node.getText(ast).replace('export ', '')).join('\n');
}

// Literal methods and route callbacks with real TypeORM, feed and Fastify. The
// narrow config/repository bindings replace Nest composition, not feed behavior.
export async function createPinnedUserFeeds(source: DataSource, config: { url: string; mediaProxy: string; externalMediaProxyEnabled: boolean }, meta: Record<string, unknown>) {
	const escapeHtml = compile(declaration('escape', ['escapeHtml']), {}, 'escapeHtml');
	const intersperse = compile(declaration('array', ['concat', 'intersperse']), {}, 'intersperse');
	const mfm = compile(`class Mfm { ${method('mfm', 'MfmService', 'toHtml')} }`, { escapeHtml, intersperse }, 'new Mfm()');
	mfm.config = config;
	const urlFunctions = compile(declaration('url', ['query', 'appendQuery']), {}, '({ query, appendQuery })');
	const drive = compile(`class Drive { ${method('file', 'DriveFileEntityService', 'getProxiedUrl')} ${method('file', 'DriveFileEntityService', 'getPublicUrl')} }`, urlFunctions, 'new Drive()');
	drive.config = config;
	drive.meta = meta;
	const user = compile(`class User { ${method('user', 'UserEntityService', 'getIdenticonUrl')} }`, {}, 'new User()');
	user.config = { ...config, host: new URL(config.url).host };
	user.meta = meta;
	const shouldHideNoteByTime = compile(declaration('hide', ['shouldHideNoteByTime']), {}, 'shouldHideNoteByTime');
	const parse = compile(`const TIME_LENGTH = 8, TIME2000 = 946684800000; ${declaration('aidx', ['parseAidx'])}`, {}, 'parseAidx');
	const feedService = compile(`class FeedService { ${method('feed', 'FeedService', 'packFeed')} }`, { Feed, In, IsNull, mfmParse, shouldHideNoteByTime }, 'new FeedService()');
	Object.assign(feedService, {
		config: { ...config, host: new URL(config.url).host },
		userProfilesRepository: source.getRepository(MiUserProfile), notesRepository: source.getRepository(MiNote), driveFilesRepository: source.getRepository(MiDriveFile),
		userEntityService: user, driveFileEntityService: drive, idService: { parse }, mfmService: mfm,
	});
	const start = sources.client.indexOf('const getFeed = async');
	const end = sources.client.indexOf('//#region SSR', start);
	assert.ok(start > 0 && end > start);
	const errorStart = sources.client.indexOf('fastify.setErrorHandler<FastifyError>');
	const errorEnd = sources.client.indexOf('\n\t\t});', errorStart) + '\n\t\t});'.length;
	assert.ok(errorStart > end && errorEnd > errorStart);
	const HtmlTemplateService = compile(`class Html { ${method('html-template', 'HtmlTemplateService', 'replyHtml')} }`, {}, 'Html');
	const Acct = { parse: compile(declaration('acct', ['parse']), {}, 'parse') };
	const routes = compile(`class Routes { register(fastify) { ${sources.client.slice(start, end)} ${sources.client.slice(errorStart, errorEnd)} } }`, {
		Acct, IsNull, randomUUID, HtmlTemplateService, ErrorPage: ({ code, id }: { code: string; id: string }) => pinnedFeedErrorPage(code, id),
	}, 'new Routes()');
	Object.assign(routes, { usersRepository: source.getRepository(MiUser), meta, feedService, clientLoggerService: { logger: { error() {} } } });
	const app = Fastify();
	routes.register(app);
	await app.listen({ host: '127.0.0.1', port: 0 });
	return { app, origin: `http://127.0.0.1:${(app.server.address() as { port: number }).port}` };
}
