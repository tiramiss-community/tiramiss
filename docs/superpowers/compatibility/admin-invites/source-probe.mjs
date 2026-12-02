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
process.env.TZ = 'Asia/Tokyo';
const comparisonCode = ts.transpileModule(readFileSync(new URL('../../../../packages/backend-next/test/helpers/admin-invite-comparison.ts', import.meta.url), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const { createTicketNormalizer } = await import('data:text/javascript,' + encodeURIComponent(comparisonCode));
const pin = '8e07cf085adf7009583d234a208e30436f020e26';
const root = process.env.UPSTREAM_ROOT; assert(root); assert(['--pg'].includes(process.argv[2]));
const sha = x => createHash('sha256').update(x).digest('hex');
const manifest = [], modules = new Map();
let collision = false, randomCounter = 0;
let now = JSON.parse(readFileSync(new URL('corpus.json', import.meta.url))).now;
class FixedDate extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
const actual = new Set(['server/api/endpoint-base.ts', 'core/entities/InviteCodeEntityService.ts', ...['create','list'].map(x => `server/api/endpoints/admin/invite/${x}.ts`), 'core/ModerationLogService.ts', 'core/QueryService.ts', 'core/IdService.ts', 'misc/generate-invite-code.ts', 'misc/secure-rndstr.ts', 'decorators.ts', 'const.ts', 'misc/bigint.ts', 'misc/prelude/await-all.ts', 'server/api/error.ts', ...['aid','aidx','meid','meidg','object-id','ulid'].map(x => `misc/id/${x}.ts`)]);
class Unused { constructor() { throw Error('unused source dependency instantiated'); } }
const stubbed = new Set(['core/RoleService.ts','core/entities/UserEntityService.ts']);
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
  if (specifier === '@/server/api/endpoint-base.js') return { Endpoint: class extends load('server/api/endpoint-base.ts').Endpoint { constructor(meta, schema, handler) { super(meta, schema, handler); Object.assign(this, {meta, schema, handler}); } } };
  if (specifier === 'nanoid') return { customAlphabet: (_alphabet, size) => () => '0'.repeat(size) };
  if (specifier === 'node:crypto' && relative === 'misc/secure-rndstr.ts') return { randomBytes: () => Buffer.from([(Math.floor(Math.floor(randomCounter / 8) / 32 ** (7 - randomCounter++ % 8)) % 32) * 8]) };
  if (['typeorm','ulid','node:crypto','node:fs','ajv'].includes(specifier)) return require(specifier);
  const resolved = (specifier.startsWith('@/') ? specifier.slice(2) : path.posix.normalize(path.posix.join(path.posix.dirname(relative), specifier))).replace(/\.js$/, '.ts');
  if (stubbed.has(resolved)) return { [path.basename(resolved, '.ts')]: Unused };
  return load(resolved);
 };
 const code = ts.transpileModule(bytes.toString(), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, experimentalDecorators: true, emitDecoratorMetadata: false } }).outputText;
 vm.runInNewContext(code, { module, exports: module.exports, require: localRequire, Date: FixedDate, JSON, Object, Map, Set, Promise, Buffer, URL, Reflect, Symbol, console }, { filename: file });
 return module.exports;
}

const request = JSON.parse(readFileSync(0, 'utf8'));
const { createDataSource } = await import(new URL('../../../../packages/backend-next/built/platform/database/data-source.js', import.meta.url));
const database = createDataSource(request.database); await database.initialize();
const tickets = database.getRepository('registration_ticket'), users = database.getRepository('user');
const repositoryPath = 'packages/backend/src/models/_.ts';
const repositoryBytes = execFileSync('git',['-C',root,'show',`${pin}:${repositoryPath}`]);
manifest.push({path:repositoryPath,sha256:sha(repositoryBytes),gitBlob:execFileSync('git',['-C',root,'rev-parse',`${pin}:${repositoryPath}`]).toString().trim()});
const repositoryTree = ts.createSourceFile('models.ts',repositoryBytes.toString(),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const declaration = repositoryTree.statements.filter(ts.isVariableStatement).flatMap(statement=>statement.declarationList.declarations).find(node=>node.name.getText(repositoryTree)==='miRepository');
const method = declaration.initializer.expression.properties.find(node=>node.name.getText(repositoryTree)==='insertOne');
tickets.insertOne = vm.runInNewContext(`(async function(${method.parameters.map(p=>p.name.getText(repositoryTree)).join(',')})${method.body.getText(repositoryTree)})`).bind(tickets);

const { IdService } = load('core/IdService.ts'); const ids = new IdService({ id: 'aidx' });
const { QueryService } = load('core/QueryService.ts'); const query = new QueryService(null,null,null,null,null,null,null,null,ids);
const { InviteCodeEntityService } = load('core/entities/InviteCodeEntityService.ts');
let userLoadFail = false;
const packUser = async src => { if (userLoadFail) throw new Error('injected user loading failure'); const user = typeof src === 'string' ? await users.findOneByOrFail({id:src}) : src; return {id:user.id,username:user.username}; };
const packer = new InviteCodeEntityService(tickets, {pack:packUser,packMany:src=>Promise.all(src.map(packUser))}, ids);
const roleService = { getUserRoles: async id => id === 'mod' ? [{isModerator:true}] : [], isModerator: async me => ['mod','admin'].includes(me.id), isAdministrator: async me => me.id === 'admin' };
const { ModerationLogService } = load('core/ModerationLogService.ts');
const logs = database.getRepository('moderation_log');
const logService = new ModerationLogService(logs, ids);
const pendingLogs = [];
const moderation = { log(...args) { const task = logService.log(...args); pendingLogs.push(task.catch(() => {})); } };
const endpoints = new Map();
for (const name of ['create','list']) {
 const Endpoint = load(`server/api/endpoints/admin/invite/${name}.ts`).default;
 endpoints.set('admin/invite/'+name, name === 'create' ? new Endpoint(tickets,packer,ids,moderation) : new Endpoint(tickets,packer));
}
const gatePath = 'packages/backend/src/server/api/ApiCallService.ts';
const gateBytes = execFileSync('git',['-C',root,'show',`${pin}:${gatePath}`]);
manifest.push({path:gatePath,sha256:sha(gateBytes),gitBlob:execFileSync('git',['-C',root,'rev-parse',`${pin}:${gatePath}`]).toString().trim()});
const gateText = gateBytes.toString();
const gateSlice = gateText.slice(gateText.indexOf('\t\tif (ep.meta.requireCredential ||'),gateText.indexOf('\n\t\t// Cast non JSON input'));
const gateModule = {exports:{}};
const gateCode = ts.transpileModule(`export async function gate(ep,user,token) {${gateSlice}}`,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
vm.runInNewContext(gateCode,{module:gateModule,exports:gateModule.exports,ApiError:load('server/api/error.ts').ApiError});
const corpusBytes = readFileSync(new URL('corpus.json',import.meta.url)), corpus = JSON.parse(corpusBytes);
const observations = [];
try {
 for (const c of corpus.cases) {
  now = corpus.now; randomCounter = 0; userLoadFail = c.userLoadFail ?? false;
  await logs.createQueryBuilder().delete().execute();
  await tickets.createQueryBuilder().delete().execute();
  await tickets.insert(corpus.tickets.map(row=>({...row,usedAt:row.usedAt?new Date(row.usedAt):null,expiresAt:row.expiresAt?new Date(row.expiresAt):null})));
  const originalInsert = tickets.insertOne;
  let inserts = 0;
  const pending = [];
  tickets.insertOne = (...args) => {
   const task = ++inserts === c.failAt ? Promise.reject(Object.assign(new Error('injected insert failure'),{code:'INJECTED'})) : originalInsert(...args);
   pending.push(task); return task;
  };
  const originalLogInsert = logs.insert.bind(logs);
  if (c.auditFail) logs.insert = async () => { throw new Error('injected audit failure'); };
  let result;
  const endpoint = endpoints.get(c.endpoint), input = structuredClone(c.input);
  try {
   const me = await users.findOneByOrFail({id:c.actor});
   await gateModule.exports.gate.call({meta:{rootUserId:'admin'},roleService},{meta:endpoint.meta},me,null);
   result = {status:200,result:await endpoint.exec(input,me,null)};
  } catch (error) {
   assert(error.id || c.failAt || c.userLoadFail || c.input.offset < 0, `unexpected source failure in ${c.id}: ${error.stack}`);
   result = error.id ? {error:{code:error.code,id:error.id,message:error.message,kind:error.kind,...(error.info ? {info:error.info} : {})}} : {error:{code:'INTERNAL_ERROR'}};
  }
  await Promise.allSettled(pending); await Promise.all(pendingLogs.splice(0));
  tickets.insertOne = originalInsert; logs.insert = originalLogInsert;
  const rawState=(await tickets.find({order:{id:'ASC'}})).map(({id,code,createdById,usedById,usedAt,expiresAt,pendingUserId})=>({id,code,createdById,usedById,usedAt:usedAt?.toISOString()??null,expiresAt:expiresAt?.toISOString()??null,pendingUserId}));
  const normalize = createTicketNormalizer(rawState, corpus.tickets);
  result = normalize(result);
  const state = normalize(rawState);
  const audit = normalize((await logs.find()).map(({userId,type,info})=>({userId,type,info:JSON.parse(JSON.stringify(info))})));
  observations.push({id:c.id,result,state,audit});
 }
 process.stdout.write(JSON.stringify({upstreamCommit:pin,corpusSha256:sha(corpusBytes),manifest,meta:[...endpoints].map(([name,endpoint])=>({name,meta:endpoint.meta,schema:endpoint.schema})),cases:observations},null,2)+'\n');
} finally {await database.destroy();}
