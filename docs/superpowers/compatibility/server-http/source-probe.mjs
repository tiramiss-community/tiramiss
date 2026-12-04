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

const root = new URL('../../../../', import.meta.url);
const require = createRequire(new URL('packages/backend-next/package.json', root));
const ts = require('typescript');
const Fastify = require('fastify');
const pin = '8e07cf085adf7009583d234a208e30436f020e26';
const path = 'packages/backend/src/server/ServerService.ts';
const source = execFileSync('git', ['show', `${pin}:${path}`], { cwd: root });
const ast = ts.createSourceFile(path, source.toString(), ts.ScriptTarget.Latest, true);
const service = ast.statements.find(node => ts.isClassDeclaration(node) && node.name.text === 'ServerService');
const launch = service.members.find(node => node.name?.getText(ast) === 'launch');
const hooks = launch.body.statements.filter(node => ts.isIfStatement(node)
 && ['this.config.url.startsWith', '!this.meta.allowExternalApRedirect'].some(text => node.expression.getText(ast).startsWith(text)));
assert.equal(hooks.length, 2);
const register = new vm.Script(`(function(fastify) { ${hooks.map(node => node.getText(ast)).join('\n')} })`);
const corpusBytes = readFileSync(new URL('./corpus.json', import.meta.url));
const corpus = JSON.parse(corpusBytes);
const observations = [];
for (const input of corpus.cases) {
 const app = Fastify();
 const config = { ...input.config, host: new URL(input.config.url).host };
 register.runInNewContext({ process: { env: { NODE_ENV: input.mode } } }).call({ config, meta: { allowExternalApRedirect: input.allow } }, app);
 app.get('/test', (_request, reply) => {
  if (input.location !== null) reply.header('location', input.location);
  reply.header('cache-control', 'public, max-age=180');
  return reply.code(input.status).send(input.body);
 });
 await app.listen({ port: 0, host: '127.0.0.1' });
 try {
  const response = await fetch(`http://127.0.0.1:${app.server.address().port}/test`, { headers: { accept: input.accept }, redirect: 'manual' });
  observations.push({ id: input.id, status: response.status, headers: Object.fromEntries(['strict-transport-security', 'location', 'link', 'content-type', 'cache-control'].map(key => [key, response.headers.get(key)])), body: await response.text() });
 } finally { await app.close(); }
}
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const output = JSON.stringify({ upstreamRevision: pin, source: { path, sha256: sha(source) }, corpusSha256: sha(corpusBytes), nodeVersion: process.version, fastifyVersion: require('fastify/package.json').version, observationKind: 'literal ServerService HSTS and onSend hooks; real listening Fastify with synthetic route and explicit Meta/config; not full application', cases: observations }, null, 2) + '\n';
const target = new URL('./observations.json', import.meta.url);
assert(['--write', '--check'].includes(process.argv[2]));
if (process.argv[2] === '--write') writeFileSync(target, output);
else assert.equal(readFileSync(target, 'utf8'), output);
console.log(`${observations.length} source HTTP observations PASS`);
