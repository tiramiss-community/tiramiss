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
let collision = false, randomCounter = 0;
let now = JSON.parse(readFileSync(new URL('corpus.json', import.meta.url))).now;
class FixedDate extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
const actual = new Set(['core/entities/InviteCodeEntityService.ts', ...['create','delete','limit','list'].map(x => `server/api/endpoints/invite/${x}.ts`), 'core/QueryService.ts', 'core/IdService.ts', 'misc/generate-invite-code.ts', 'misc/secure-rndstr.ts', 'decorators.ts', 'const.ts', 'misc/bigint.ts', 'misc/prelude/await-all.ts', 'server/api/error.ts', ...['aid','aidx','meid','meidg','object-id','ulid'].map(x => `misc/id/${x}.ts`)]);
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
  if (specifier === '@/server/api/endpoint-base.js') return { Endpoint: class { constructor(meta, schema, handler) { Object.assign(this, {meta, schema, handler}); } } };
  if (specifier === 'nanoid') return { customAlphabet: (_alphabet, size) => () => '0'.repeat(size) };
  if (specifier === 'node:crypto' && relative === 'misc/secure-rndstr.ts') return { randomBytes: () => Buffer.from([(collision ? 1 : randomCounter++ % 32) * 8]) };
  if (['typeorm','ulid','node:crypto'].includes(specifier)) return require(specifier);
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
const packUser = async src => { const user = typeof src === 'string' ? await users.findOneByOrFail({id:src}) : src; return {id:user.id,username:user.username}; };
const packer = new InviteCodeEntityService(tickets, {pack:packUser,packMany:src=>Promise.all(src.map(packUser))}, ids);
let policies;
const roleService = { getUserPolicies: async () => policies, getUserRoles: async id => id === 'mod' ? [{isModerator:true}] : [], isModerator: async me => ['mod','admin'].includes(me.id) };
const endpoints = new Map();
for (const name of ['create','delete','limit','list']) {
 const Endpoint = load(`server/api/endpoints/invite/${name}.ts`).default;
 endpoints.set('invite/'+name, name === 'create' ? new Endpoint(tickets,packer,ids,roleService) : name === 'delete' ? new Endpoint(tickets,roleService) : name === 'limit' ? new Endpoint(tickets,roleService,ids) : new Endpoint(tickets,packer,query));
}
const gatePath = 'packages/backend/src/server/api/ApiCallService.ts';
const gateBytes = execFileSync('git',['-C',root,'show',`${pin}:${gatePath}`]);
manifest.push({path:gatePath,sha256:sha(gateBytes),gitBlob:execFileSync('git',['-C',root,'rev-parse',`${pin}:${gatePath}`]).toString().trim()});
const gateText = gateBytes.toString();
const gateSlice = gateText.slice(gateText.indexOf('\t\tif (ep.meta.requireCredential ||'),gateText.indexOf('\n\t\t// Cast non JSON input'));
const gateModule = {exports:{}};
const gateCode = ts.transpileModule(`export async function gate(ep,user,token) {${gateSlice}}`,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
vm.runInNewContext(gateCode,{module:gateModule,exports:gateModule.exports,ApiError:load('server/api/error.ts').ApiError});
const ajv = new Ajv({useDefaults:true}); ajv.addFormat('misskey:id',/^[a-zA-Z0-9]+$/);
const corpusBytes = readFileSync(new URL('corpus.json',import.meta.url)), corpus = JSON.parse(corpusBytes);
const fixtureIds = new Set(corpus.tickets.map(row=>row.id));
function normalize(value) {
 if (Array.isArray(value)) return value.map(normalize);
 if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,key==='id' && !fixtureIds.has(item) && !corpus.users.some(u=>u.id===item) && item!=='joinrace' ? 'generated' : key==='code' && !item.startsWith('FIXTURE') ? 'RANDOM__'+item.slice(8) : normalize(item)]));
 return value;
}
collision = true;
const generatedCode = load('misc/generate-invite-code.ts').generateInviteCode();
const observations = [];
try {
 for (const c of corpus.cases) {
  now = c.clockStart ?? corpus.now;
  policies = {canInvite:true,inviteLimit:10,inviteLimitCycle:60,inviteExpirationTime:30,...c.policies};
  collision = c.collision ?? false; randomCounter = 0;
  await tickets.createQueryBuilder().delete().execute();
  await tickets.insert(corpus.tickets.map(row=>({...row,usedAt:row.usedAt?new Date(row.usedAt):null,expiresAt:row.expiresAt?new Date(row.expiresAt):null})));
  if (c.mutateSelected) {
   await users.insert({id:'joinrace',username:'before',usernameLower:'before'});
   await tickets.update(corpus.tickets.find(row=>row.usedAt).id,{usedById:'joinrace'});
  }
  const originalBuilder=tickets.createQueryBuilder.bind(tickets);
  if (c.mutateSelected) tickets.createQueryBuilder=(...args)=>{const query=originalBuilder(...args), getMany=query.getMany.bind(query);query.getMany=async()=>{const rows=await getMany();await users.delete('joinrace');return rows;};return query;};
  if (c.fail) {
   await database.query(`CREATE FUNCTION fail_invite_probe() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture failure'; END $$`);
   await database.query(`CREATE TRIGGER invite_probe_failure BEFORE INSERT ON registration_ticket FOR EACH ROW EXECUTE FUNCTION fail_invite_probe()`);
  }
  let reads=0,release; const barrier=new Promise(resolve=>{release=resolve;});
  const originalCount=tickets.countBy.bind(tickets);
  if (c.afterCountNow) tickets.countBy=async (...args)=>{const count=await originalCount(...args);now=c.afterCountNow;return count;};
  if (c.parallel && !c.collision) tickets.countBy=async (...args)=>{const count=await originalCount(...args); if (++reads===c.parallel.length) release(); await barrier; return count;};
  async function execute(actor) {
   const endpoint=endpoints.get(c.endpoint), input=structuredClone(c.input);
   try {
    const me=await users.findOneByOrFail({id:actor});
    await gateModule.exports.gate.call({meta:{rootUserId:'admin'},roleService},{meta:endpoint.meta},me,null);
    if (!ajv.compile(endpoint.schema)(input)) return {error:{code:'INVALID_PARAM'}};
    const result=await endpoint.handler(input,me);
    return result===undefined?{status:204}:{status:200,result:normalize(result)};
   } catch (error) {
    assert(error.id || (c.fail && error.code==='P0001') || (c.collision && error.code==='23505'), `unexpected source failure in ${c.id}: ${error.stack}`);
    return error.code && error.id ? {error:{code:error.code,id:error.id,message:error.message,kind:error.kind}} : {error:{code:'INTERNAL_ERROR'}};
   }
  }
  const results=await Promise.all((c.parallel??[c.actor]).map(execute));
  tickets.countBy=originalCount; tickets.createQueryBuilder=originalBuilder;
  if (c.fail) {await database.query('DROP TRIGGER invite_probe_failure ON registration_ticket'); await database.query('DROP FUNCTION fail_invite_probe()');}
  const state=normalize((await tickets.find({order:{id:'ASC'}})).map(({id,code,createdById,usedById,usedAt,expiresAt,pendingUserId})=>({id,code,createdById,usedById,usedAt:usedAt?.toISOString()??null,expiresAt:expiresAt?.toISOString()??null,pendingUserId})));
  observations.push({id:c.id,results:results.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))),state});
 }
 process.stdout.write(JSON.stringify({upstreamCommit:pin,generatedCode,corpusSha256:sha(corpusBytes),manifest,meta:[...endpoints].map(([name,endpoint])=>({name,meta:endpoint.meta,schema:endpoint.schema})),cases:observations},null,2)+'\n');
} finally {await database.destroy();}
