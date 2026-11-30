/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
const require = createRequire(new URL('../../../../packages/backend-next/package.json', import.meta.url));
const ts = require('typescript');
const { Ajv } = require('ajv');
const pin = '8e07cf085adf7009583d234a208e30436f020e26';
const root = process.env.UPSTREAM_ROOT; assert(root); assert(['--pg'].includes(process.argv[2]));
const sha = x => createHash('sha256').update(x).digest('hex');
const manifest = [], modules = new Map();
const actual = new Set(['core/entities/PageEntityService.ts', 'server/api/endpoints/pages/show.ts', 'core/QueryService.ts', 'core/entities/PageLikeEntityService.ts', ...['pages/like','pages/unlike','pages/featured','i/pages','i/page-likes','users/pages'].map(x => `server/api/endpoints/${x}.ts`), 'core/entities/DriveFileEntityService.ts', 'core/IdService.ts', 'decorators.ts', 'const.ts', 'misc/clone.ts', 'misc/bigint.ts', 'misc/is-mime-image.ts', 'misc/unique-by-key.ts', 'misc/prelude/await-all.ts', 'misc/prelude/url.ts', 'server/api/error.ts', ...['aid','aidx','meid','meidg','object-id','ulid'].map(x => `misc/id/${x}.ts`)]);
class Unused { constructor() { throw Error('unused source dependency instantiated'); } }
const stubbed = new Set(['core/UtilityService.ts','core/VideoProcessingService.ts','core/entities/UserEntityService.ts','core/entities/DriveFolderEntityService.ts']);
function load(relative) {
 if (modules.has(relative)) return modules.get(relative).exports;
 assert(actual.has(relative), `undeclared source dependency: ${relative}`);
 const file = `packages/backend/src/${relative}`;
 const bytes = execFileSync('git', ['-C', root, 'show', `${pin}:${file}`]);
 manifest.push({ path: file, sha256: sha(bytes), gitBlob: execFileSync('git', ['-C', root, 'rev-parse', `${pin}:${file}`]).toString().trim() });
 const module = { exports: {} }; modules.set(relative, module);
 const localRequire = specifier => {
  if (specifier === '@nestjs/common') return { Inject: () => () => {}, Injectable: () => () => {}, forwardRef: fn => fn };
  if (specifier === '@/di-symbols.js') return { DI: {} };
  if (specifier === '@/server/api/endpoint-base.js') return { Endpoint: class { constructor(meta, schema, handler) { Object.assign(this, {meta, schema, handler}); } } };
  if (specifier === 'nanoid') return { customAlphabet: (_alphabet, size) => () => '0'.repeat(size) };
  if (['typeorm','ulid','node:crypto'].includes(specifier)) return require(specifier);
  const resolved = (specifier.startsWith('@/') ? specifier.slice(2) : path.posix.normalize(path.posix.join(path.posix.dirname(relative), specifier))).replace(/\.js$/, '.ts');
  if (stubbed.has(resolved)) return { [path.basename(resolved, '.ts')]: Unused };
  return load(resolved);
 };
 const code = ts.transpileModule(bytes.toString(), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, experimentalDecorators: true, emitDecoratorMetadata: false } }).outputText;
 vm.runInNewContext(code, { module, exports: module.exports, require: localRequire, Date, JSON, Object, Map, Set, Promise, Buffer, URL, Reflect, Symbol, console }, { filename: file });
 return module.exports;
}

const request = JSON.parse(readFileSync(0, 'utf8'));
const { createDataSource } = await import(new URL('../../../../packages/backend-next/built/platform/database/data-source.js', import.meta.url));
const database = createDataSource(request.database);
await database.initialize();
const { PageEntityService } = load('core/entities/PageEntityService.ts');
const { DriveFileEntityService } = load('core/entities/DriveFileEntityService.ts');
const { PageLikeEntityService } = load('core/entities/PageLikeEntityService.ts');
const { QueryService } = load('core/QueryService.ts');
const { IdService } = load('core/IdService.ts');
const ids = new IdService({id:'aidx'});
const queryService = new QueryService(null,null,null,null,null,null,null,null,ids);
const pages = database.getRepository('page'), likes = database.getRepository('page_like');
const userService = {async pack(src) { const user = typeof src === 'string' ? await database.getRepository('user').findOneByOrFail({id:src}) : src; return {id:user.id,username:user.username}; }};
userService.packMany = src => Promise.all(src.map(user => userService.pack(user)));
const fileService = new DriveFileEntityService({url:'https://local',mediaProxy:'https://local/proxy',externalMediaProxyEnabled:false},{proxyRemoteFiles:false},database.getRepository('drive_file'),userService,{},{},{},ids);
const pending = [], failures = [];
// Capture the same unawaited counter promise without changing the handler's completion boundary.
const pageRepository = Object.create(pages);
for (const name of ['increment','decrement']) {
 pageRepository[name] = (...args) => {
  const operation = pages[name](...args);
  pending.push(operation.catch(error => { failures.push(error.code); }));
  return operation.catch(() => {});
 };
}
const pageService = new PageEntityService(pageRepository, likes, database.getRepository('drive_file'), userService, fileService, ids);
const likeService = new PageLikeEntityService(likes, pageService);
const corpusBytes = readFileSync(new URL('corpus.json', import.meta.url)), corpus = JSON.parse(corpusBytes);
const endpoints = new Map();
for (const name of ['pages/like','pages/unlike','pages/featured','i/pages','i/page-likes','users/pages']) {
 const Endpoint = load(`server/api/endpoints/${name}.ts`).default;
 endpoints.set(name, name === 'pages/like' ? new Endpoint(pageRepository,likes,ids) : name === 'pages/unlike' ? new Endpoint(pageRepository,likes) : name === 'pages/featured' ? new Endpoint(pageRepository,pageService) : name === 'i/page-likes' ? new Endpoint(likes,likeService,queryService) : new Endpoint(pageRepository,pageService,queryService));
}
const ajv = new Ajv({useDefaults:true}); ajv.addFormat('misskey:id',/^[a-zA-Z0-9]+$/);
const observations = [];
try {
 for (const c of corpus.cases) {
  await pages.createQueryBuilder().delete().execute();
  for (const page of corpus.pages) await pages.insert({...page,updatedAt:new Date(page.updatedAt)});
  await likes.insert(corpus.likes);
  if (c.fail) {
   await database.query(`CREATE FUNCTION fail_page_like_probe() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture failure'; END $$`);
   await database.query(`CREATE TRIGGER page_like_probe_failure BEFORE ${c.fail === 'count' ? 'UPDATE ON page' : 'INSERT OR DELETE ON page_like'} FOR EACH ROW EXECUTE FUNCTION fail_page_like_probe()`);
  }
  let reads = 0, release;
  const barrier = new Promise(resolve => {release=resolve;});
  const readMethod = c.endpoint === 'pages/unlike' ? 'findOneBy' : 'exists';
  const originalRead = likes[readMethod].bind(likes);
  if (c.parallel) likes[readMethod] = async (...args) => { const exists = await originalRead(...args); if (++reads === c.parallel.length) release(); await barrier; return exists; };
  async function execute(actor) {
   const endpoint = endpoints.get(c.endpoint), input = structuredClone(c.input);
   try {
    if (!ajv.compile(endpoint.schema)(input)) return {error:{code:'INVALID_PARAM'}};
    const result = await endpoint.handler(input,actor?{id:actor}:null);
    return result === undefined ? {status:204} : {status:200,result};
   } catch (error) {
    assert(error.id || (c.fail && error.code === 'P0001') || (c.parallel && error.code === '23505'), `unexpected source failure in ${c.id}: ${error.stack}`);
    return error.code && error.id ? {error:{code:error.code,id:error.id,message:error.message}} : {error:{code:'INTERNAL_ERROR'}};
   } finally {
    // An operation rejected before the read barrier must release its waiting peer.
    if (c.parallel) release();
   }
  }
  const results = (c.parallel ? await Promise.all(c.parallel.map(execute)) : [await execute(c.actor)]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
  await Promise.all(pending.splice(0));
  likes[readMethod] = originalRead;
  if (c.fail) {
   await database.query(`DROP TRIGGER page_like_probe_failure ON ${c.fail === 'count' ? 'page' : 'page_like'}`);
   await database.query('DROP FUNCTION fail_page_like_probe()');
  }
  const state = {likes:(await likes.find({order:{pageId:'ASC',userId:'ASC'}})).map(({pageId,userId})=>({pageId,userId})),counts:(await pages.find({order:{id:'ASC'}})).map(({id,likedCount})=>({id,likedCount}))};
  observations.push({id:c.id,results,state,countFailures:failures.splice(0).length});
 }
 process.stdout.write(JSON.stringify({upstreamCommit:pin,corpusSha256:sha(corpusBytes),manifest,meta:[...endpoints].map(([name,endpoint])=>({name,meta:endpoint.meta,schema:endpoint.schema})),cases:observations},null,2)+'\n');
} finally {await database.destroy();}
