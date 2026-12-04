/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import ts from 'typescript';
import { pinnedFeedErrorPage } from './pinned-user-feeds.js';

function sources(directory: string): Record<string, string> {
	const root = new URL(`../fixtures/${directory}/`, import.meta.url);
	const manifest = JSON.parse(readFileSync(new URL('manifest.json', root), 'utf8'));
	assert.equal(manifest.revision, '8e07cf085adf7009583d234a208e30436f020e26');
	return Object.fromEntries(Object.entries(manifest.files as Record<string, { sha256: string }>).map(([name, record]) => {
		const text = readFileSync(new URL(`${name}.ts.txt`, root), 'utf8');
		assert.equal(createHash('sha256').update(text).digest('hex'), record.sha256);
		return [name, text];
	}));
}

function compile(source: string, bindings: Record<string, unknown>): void {
	const javascript = ts.transpileModule(source, { compilerOptions: {
		target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
		jsx: ts.JsxEmit.ReactJSX, jsxImportSource: '@kitajs/html',
	}, fileName: 'source.tsx' }).outputText;
	new Function(...Object.keys(bindings), javascript).call({ config: { maxFileSize: 4194304 }, clientLoggerService: { logger: { error() {} } } }, ...Object.values(bindings));
}

/** Literal pinned routes, CORS/cache setup, FlushPage and client error handler; no full application or DB. */
export function createBrowserControlSource(url: string) {
	const browser = sources('browser-control');
	const feeds = sources('user-feeds');
	const api = ts.createSourceFile('api.ts', browser.api, ts.ScriptTarget.Latest, true);
	const owner = api.statements.find((node): node is ts.ClassDeclaration => ts.isClassDeclaration(node) && node.name?.text === 'ApiServerService')!;
	const method = owner.members.find(node => node.name?.getText(api) === 'createServer') as ts.MethodDeclaration;
	const apiStatements = method.body!.statements.filter(node => {
		const text = node.getText(api);
		return text.startsWith('fastify.register(cors,') || text.startsWith('fastify.register(multipart,') || text.startsWith("fastify.addHook('onRequest',") || text.startsWith("fastify.all('/clear-browser-cache',");
	});
	assert.equal(apiStatements.length, 4);
	const start = feeds.client.indexOf("fastify.get('/flush',");
	const end = feeds.client.indexOf('// Render base html', start);
	const errorStart = feeds.client.indexOf('fastify.setErrorHandler<FastifyError>');
	const errorEnd = feeds.client.indexOf('\n\t\t});', errorStart) + '\n\t\t});'.length;
	assert(start > 0 && end > start && errorStart > end && errorEnd > errorStart);
	const viewExports: Record<string, any> = {};
	compile(browser.flush, { require: createRequire(import.meta.url), exports: viewExports });
	const app = Fastify();
	app.register(async apiApp => {
		compile(apiStatements.map(node => node.getText(api)).join('\n'), { fastify: apiApp, cors, multipart });
	}, { prefix: '/api' });
	app.register(async client => {
		const hookStart = feeds.client.indexOf("fastify.addHook('onRequest',");
		const hookEnd = feeds.client.indexOf('\n\t\t});', hookStart) + '\n\t\t});'.length;
		assert(hookStart > 0 && hookEnd > hookStart);
		compile(`${feeds.client.slice(hookStart, hookEnd)}\n${feeds.client.slice(start, end)}\n${feeds.client.slice(errorStart, errorEnd)}`, {
			fastify: client, configUrl: new URL(url), FlushPage: viewExports.FlushPage, randomUUID,
			HtmlTemplateService: { replyHtml: async (reply: any, html: string) => reply.type('text/html; charset=utf-8').send(html) },
			ErrorPage: ({ code, id }: { code: string; id: string }) => pinnedFeedErrorPage(code, id),
		});
	});
	return app;
}
