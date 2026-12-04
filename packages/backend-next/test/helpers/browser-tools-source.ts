/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import Fastify from 'fastify';
import ts from 'typescript';

function source(directory: string, name: string, extension: string): string {
	const root = new URL(`../fixtures/${directory}/`, import.meta.url);
	const manifest = JSON.parse(readFileSync(new URL('manifest.json', root), 'utf8'));
	assert.equal(manifest.revision, '8e07cf085adf7009583d234a208e30436f020e26');
	const text = readFileSync(new URL(`${name}.${extension}.txt`, root), 'utf8');
	assert.equal(createHash('sha256').update(text).digest('hex'), manifest.files[name].sha256);
	return text;
}

function compile(text: string, bindings: Record<string, unknown>): Record<string, any> {
	const output: Record<string, any> = {};
	const javascript = ts.transpileModule(text, { fileName: 'view.tsx', compilerOptions: {
		target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
		jsx: ts.JsxEmit.ReactJSX, jsxImportSource: '@kitajs/html',
	} }).outputText;
	new Function('require', 'exports', ...Object.keys(bindings), javascript)(createRequire(import.meta.url), output, ...Object.values(bindings));
	return output;
}

/** Fixed route callbacks, client frame hook and real page rendering, without Nest/DB/SPA. */
export function createBrowserToolsSource() {
	const { version } = JSON.parse(readFileSync(new URL('../fixtures/browser-tools/manifest.json', import.meta.url), 'utf8'));
	assert.equal(version, '2026.10.1-alpha.0');
	const clientText = source('user-feeds', 'client', 'ts');
	const client = ts.createSourceFile('client.ts', clientText, ts.ScriptTarget.Latest, true);
	const owner = client.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'ClientServerService') as ts.ClassDeclaration;
	const method = owner.members.find(node => node.name?.getText(client) === 'createServer') as ts.MethodDeclaration;
	const statements = method.body!.statements.filter(node => {
		const text = node.getText(client);
		return text.startsWith("fastify.addHook('onRequest',") || text.startsWith("fastify.get('/bios',") || text.startsWith("fastify.get('/cli',");
	});
	assert.equal(statements.length, 3);
	const htmlText = source('user-feeds', 'html-template', 'ts');
	const html = ts.createSourceFile('html.ts', htmlText, ts.ScriptTarget.Latest, true);
	const htmlClass = html.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'HtmlTemplateService') as ts.ClassDeclaration;
	const reply = htmlClass.members.find(node => node.name?.getText(html) === 'replyHtml')!;
	const { HtmlTemplateService } = compile(`export class HtmlTemplateService { ${reply.getText(html)} }`, {});
	const app = Fastify();
	const views = Object.assign({}, ...['bios', 'cli'].map(name => compile(source('browser-tools', name, 'tsx'), {})));
	compile(`export function register(fastify) { ${statements.map(node => node.getText(client)).join('\n')} }`, { HtmlTemplateService, ...views }).register.call({ config: { version } }, app);
	return app;
}
