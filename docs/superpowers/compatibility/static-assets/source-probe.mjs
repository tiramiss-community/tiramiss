/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, mkdir, writeFile, readFile, utimes, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createServer, request } from 'node:http';
import vm from 'node:vm';

const root = new URL('../../../../', import.meta.url);
const require = createRequire(new URL('packages/backend-next/package.json', root));
const ts = require('typescript');
const upstream = process.env.BACKEND_NEXT_UPSTREAM_PATH ?? '/tmp/tiramiss-fixed-161e';
const sourceRequire = createRequire(process.env.BACKEND_NEXT_SOURCE_DEPENDENCIES ?? `${upstream}/packages/backend/package.json`);
const corpusBytes = await readFile(new URL('corpus.json', import.meta.url));
const corpus = JSON.parse(corpusBytes);
const pin = corpus.upstreamRevision;
const sha = value => createHash('sha256').update(value).digest('hex');
const sourcePath = 'packages/backend/src/server/web/ClientServerService.ts';
const source = execFileSync('git', ['show', `${pin}:${sourcePath}`], { cwd: upstream });
const hooks = execFileSync('git', ['show', `${pin}:packages/backend/src/misc/fastify-hook-handlers.ts`], { cwd: upstream });
const manifest = JSON.parse(execFileSync('git', ['show', `${pin}:packages/backend/package.json`], { cwd: upstream }));
for (const name of ['fastify', '@fastify/static', '@fastify/http-proxy']) assert.equal(manifest.dependencies[name], sourceRequire(name + '/package.json').version);
assert.equal(createRequire(sourceRequire.resolve('@fastify/static'))('@fastify/send/package.json').version, require('@fastify/send/package.json').version);
const ast = ts.createSourceFile(sourcePath, source.toString(), ts.ScriptTarget.Latest, true);
const service = ast.statements.find(node => ts.isClassDeclaration(node) && node.name.text === 'ClientServerService');
const method = service.members.find(node => node.name?.getText(ast) === 'createServer');
const statements = method.body.statements.filter(node => {
 if (ts.isIfStatement(node)) return node.expression.getText(ast) === 'this.config.frontendEmbedManifestExists';
 if (!ts.isExpressionStatement(node) || !ts.isCallExpression(node.expression)) return false;
 const name = node.expression.expression.getText(ast);
 if (name === 'fastify.get') return ['/favicon.ico', '/apple-touch-icon.png', '/sw.js', '/embed.js'].includes(node.expression.arguments[0].text);
 if (name !== 'fastify.register') return false;
 return node.getText(ast).includes('this.staticAssets') || node.getText(ast).includes('this.clientAssets') || node.getText(ast).includes('this.assets') || node.getText(ast).includes('this.tarball');
});
assert.equal(statements.length, 9);
const exports = {};
const code = `export class Assets { register(fastify) { const configUrl = new URL(this.config.url); ${statements.map(node => node.getText(ast)).join('\n')} } }`;
const hookExports = {};
vm.runInNewContext(ts.transpileModule(hooks.toString(), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, { exports: hookExports });
vm.runInNewContext(ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, { exports, URL, process, console: { log() {} }, fastifyStatic: sourceRequire('@fastify/static'), fastifyProxy: Object.assign((app, options, done) => sourceRequire('@fastify/http-proxy')(app, { ...options, undici: { headersTimeout: corpus.proxyHeadersTimeoutMs } }, done), sourceRequire('@fastify/http-proxy')), ms: sourceRequire('ms').default, handleRequestRedirectToOmitSearch: hookExports.handleRequestRedirectToOmitSearch });
const assets = await mkdtemp(join(tmpdir(), 'static-assets-source-'));
const inputs = [];
for (const [path, content] of Object.entries(corpus.files)) {
 const target = join(assets, path);
 await mkdir(dirname(target), { recursive: true }); await writeFile(target, content); await utimes(target, 946684800, 946684800);
 inputs.push({ path, sha256: sha(content) });
}
const attempts = new Map();
const fake = createServer(async (req, res) => {
 const chunks = []; for await (const chunk of req) chunks.push(chunk);
 if (req.url === '/vite/timeout') return;
 if (req.url.startsWith('/vite/retry/')) {
  const attempt = (attempts.get(req.url) ?? 0) + 1; attempts.set(req.url, attempt);
  const status = req.url.endsWith('/exhausted') || (req.url.endsWith('/transient') && attempt < 3) || req.url.endsWith('/post') || req.url.endsWith('/content-length-zero') ? 503 : 200;
  const body = JSON.stringify({ method: req.method, attempt });
  res.writeHead(status, { 'content-type': 'application/json', 'retry-after': '0', 'content-length': Buffer.byteLength(body) }); res.end(body); return;
 }
 if (req.url === '/vite/header-echo') {
  const body = JSON.stringify({ nominated: req.headers['x-connection-diagnostic'] ?? null, extra: req.headers['x-remove'] ?? null, endToEnd: req.headers['x-end-to-end'] });
  res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }); res.end(body); return;
 }
 if (req.url === '/vite/response-headers') { res.writeHead(200, { connection: 'X-Connection-Diagnostic', 'x-connection-diagnostic': 'source-http1-preserves', 'x-end-to-end': 'retain', 'content-length': '0' }); res.end(); return; }
 if (req.url.startsWith('/vite/status/')) { res.writeHead(Number(req.url.split('/').pop()), { 'x-vite-fixture': 'yes', 'content-length': '0' }); res.end(); return; }
 const body = JSON.stringify({ method: req.method, url: req.url, body: Buffer.concat(chunks).toString() });
 res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body), 'x-vite-fixture': 'yes' }); res.end(body);
});
await new Promise(resolve => fake.listen(0, '127.0.0.1', resolve));
const fakePort = fake.address().port;
const previous = [process.env.VITE_PORT, process.env.EMBED_VITE_PORT];
const cases = [];
let reservation;
try {
 for (const mode of ['built', 'proxy', 'unavailable']) {
  const built = mode === 'built';
  reservation = mode === 'unavailable' ? createServer() : undefined;
  if (reservation) {
   const listening = once(reservation, 'listening');
   reservation.listen(0, '127.0.0.1');
   await listening;
  }
  const port = reservation ? reservation.address().port : fakePort;
  process.env.VITE_PORT = String(port); process.env.EMBED_VITE_PORT = String(port);
  const app = sourceRequire('fastify')();
  await app.register(sourceRequire('@fastify/static'), { root: assets, serve: false });
  const instance = new exports.Assets();
  instance.config = { url: 'http://127.0.0.1:3000', frontendEmbedManifestExists: built };
  instance.clientLoggerService = { logger: { info() {} } };
  for (const name of ['staticAssets', 'clientAssets', 'assets', 'frontendViteOut', 'frontendEmbedViteOut', 'swAssets', 'tarball']) instance[name] = join(assets, name);
  instance.register(app);
  await app.listen({ port: 0, host: '127.0.0.1' });
  try {
   if (reservation) {
    await new Promise(resolve => reservation.close(resolve));
    await new Promise(resolve => setImmediate(resolve));
   }
   const selected = built ? corpus.cases : corpus.proxyCases.filter(item => Boolean(item.unavailable) === (mode === 'unavailable'));
   for (const item of selected) {
    if (item.remove) await rm(join(assets, item.remove));
    const response = await new Promise((resolve, reject) => {
     const req = request({ hostname: '127.0.0.1', port: app.server.address().port, path: item.path, method: item.method, headers: item.headers }, async res => {
      try {
       const chunks = []; for await (const chunk of res) chunks.push(chunk);
       resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() });
      } catch (error) {
       reject(new Error(`case ${item.id}: response body read failed`, { cause: error }));
      }
     }); req.on('error', reject); req.end(item.body);
    });
    const headers = Object.fromEntries(['content-type', 'cache-control', 'content-length', 'etag', 'last-modified', 'accept-ranges', 'content-range', 'location', 'x-vite-fixture', 'x-connection-diagnostic', 'x-end-to-end'].map(name => [name, response.headers[name] ?? null]));
    if (item.remove) { await writeFile(join(assets, item.remove), corpus.files[item.remove]); await utimes(join(assets, item.remove), 946684800, 946684800); }
    cases.push({ id: item.id, mode: built ? 'built' : 'proxy', status: response.status, headers, body: response.body.replaceAll(assets, '<assets>').replaceAll(`127.0.0.1:${port}`, '127.0.0.1:<vite-port>') });
   }
  } finally { await app.close(); }
 }
} finally {
 if (reservation?.listening) await new Promise(resolve => reservation.close(resolve));
 await new Promise(resolve => fake.close(resolve)); await rm(assets, { recursive: true, force: true });
 for (const [index, key] of ['VITE_PORT', 'EMBED_VITE_PORT'].entries()) if (previous[index] === undefined) delete process.env[key]; else process.env[key] = previous[index];
}
assert.equal(cases.find(row => row.id === 'vite-query').status, 301);
assert.equal(cases.find(row => row.id === 'assets-query').status, 200);
assert.equal(cases.find(row => row.id === 'vite/test.js?v=1&v=2').status, 200);
const output = JSON.stringify({ nodeVersion: process.version, upstreamRevision: pin, corpusSha256: sha(corpusBytes), source: { path: sourcePath, sha256: sha(source), hookSha256: sha(hooks) }, transportOverrides: { headersTimeoutMs: corpus.proxyHeadersTimeoutMs }, versions: Object.fromEntries(['fastify', '@fastify/static', '@fastify/http-proxy'].map(name => [name, sourceRequire(name + '/package.json').version])), observationKind: 'literal fixed source registrations on real listening Fastify/static/proxy, actual fixture files and fake listening Vite; not full upstream application', inputs, cases }, null, 2) + '\n';
const target = new URL('observations.json', import.meta.url);
if (process.argv.includes('--check')) assert.equal(await readFile(target, 'utf8'), output, 'static observations drift');
else await writeFile(target, output);
console.log(`static source ${cases.length} cases PASS`);
