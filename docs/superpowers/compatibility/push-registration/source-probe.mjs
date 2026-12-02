/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync,writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
const require=createRequire(new URL('../../../../packages/backend-next/package.json',import.meta.url));
const ts=require('typescript');
const { Ajv }=require('ajv');
const pin='8e07cf085adf7009583d234a208e30436f020e26';
const sha=bytes => createHash('sha256').update(bytes).digest('hex');
const root=new URL('../../../../',import.meta.url);
const git=(...args) => execFileSync('git',args,{ cwd: root });
const manifest=[];
function source(path) {
	const bytes=git('show',`${pin}:${path}`);
	manifest.push({ path,gitBlob: git('rev-parse',`${pin}:${path}`).toString().trim(),sha256: sha(bytes) });
	return ts.createSourceFile(path,bytes.toString(),ts.ScriptTarget.Latest,true);
}
class ApiError extends Error {
	constructor(meta) { super(meta.message); this.code=meta.code; this.id=meta.id; }
}
const globals={ ApiError,URL,ms: () => 3600000 };
function evaluate(text) {
	return vm.runInNewContext(ts.transpile(text,{ target: ts.ScriptTarget.ES2022 }),globals);
}
const corpusBytes=readFileSync(new URL('./corpus.json',import.meta.url));
const corpus=JSON.parse(corpusBytes);
const definitions={};
for(const operation of ['register','show-registration','update-registration','unregister']) {
	const sf=source(`packages/backend/src/server/api/endpoints/sw/${operation}.ts`);
	const variables=sf.statements.flatMap(n => ts.isVariableStatement(n)? [...n.declarationList.declarations]:[]);
	const meta=evaluate(`(${variables.find(n => n.name.getText(sf)==='meta').initializer.getText(sf)})`);
	const schema=evaluate(`(${variables.find(n => n.name.getText(sf)==='paramDef').initializer.getText(sf)})`);
	const ctor=sf.statements.find(ts.isClassDeclaration).members.find(ts.isConstructorDeclaration);
	const callback=ctor.body.statements.find(n => ts.isExpressionStatement(n)&&ts.isCallExpression(n.expression)&&n.expression.expression.kind===ts.SyntaxKind.SuperKeyword).expression.arguments[2];
	globals.meta=meta;
	const handler=evaluate(`(async function(${callback.parameters.map(p => p.getText(sf)).join(',')}) ${callback.body.getText(sf)})`);
	const ajv=new Ajv({ useDefaults: true });
	definitions[operation]={ meta,handler,validate: ajv.compile(schema) };
}
const pushSource=source('packages/backend/src/core/PushNotificationService.ts');
const validMethod=pushSource.statements.find(ts.isClassDeclaration).members.find(n => n.name?.getText(pushSource)==='isValidEndpoint');
const isValidEndpoint=evaluate(`(function(endpoint) ${validMethod.body.getText(pushSource)})`);
source('packages/backend/src/models/SwSubscription.ts');
source('packages/backend/src/server/api/ApiCallService.ts');
const cacheSource=source('packages/backend/src/misc/cache.ts');
const cacheClasses=cacheSource.statements.filter(n => ts.isClassDeclaration(n)&&['RedisKVCache','MemoryKVCache'].includes(n.name.text)).map(n => n.getText(cacheSource).replaceAll('@bindThis','').replace('export class','class')).join('\n');
const cacheTarget=new URL('./cache-source.json',import.meta.url);
const cacheOutput=JSON.stringify({ upstreamCommit: pin,classes: cacheClasses },null,2)+'\n';
if(process.argv[2]==='--write') writeFileSync(cacheTarget,cacheOutput);
else assert.equal(readFileSync(cacheTarget,'utf8'),cacheOutput);
const cases=[];
for(const item of corpus.cases) {
	let rows=structuredClone(item.rows);
	const matches=(row,where) => Object.entries(where).every(([key,value]) => row[key]===value);
	const repository={
		async findOneBy(where) { return rows.find(row => matches(row,where))??null; },
		async findBy(where) { return rows.filter(row => matches(row,where)); },
		async insert(row) { rows.push(structuredClone(row)); },
		async update(id,change) { rows=rows.map(row => row.id===id? { ...row,...change }:row); },
		async delete(ids) { rows=rows.filter(row => !ids.includes(row.id)); },
	};
	const refreshes=[];
	const { meta,handler,validate }=definitions[item.operation];
	// Each VM closure retains the source endpoint's own metadata.
	globals.meta=meta;
	let error,result;
	try {
		const input=structuredClone(item.input);
		if(!validate(input)) error={ code: 'INVALID_PARAM' };
		else result=await handler.call({ swSubscriptionsRepository: repository,serverSettings: { swPublicKey: corpus.publicKey },idService: { gen: () => corpus.newId },pushNotificationService: { isValidEndpoint,refreshCache: id => refreshes.push(id) } },input,item.actor? { id: item.actor }:null);
	} catch(caught) { assert.notEqual(caught.name,'ReferenceError'); error={ code: caught.code,id: caught.id }; }
	cases.push({ id: item.id,...(error? { error }:{ result: result??null }),rows,refreshes });
}
const output=JSON.stringify({ upstreamCommit: pin,manifest,corpusSha256: sha(corpusBytes),doubles: corpus.doubles,access: Object.fromEntries(Object.entries(definitions).map(([key,{ meta }]) => [key,{ requireCredential: meta.requireCredential,secure: meta.secure??false }])),cases },null,2)+'\n';
const target=new URL('./observations.json',import.meta.url);
if(process.argv[2]==='--write') writeFileSync(target,output);
else { assert.equal(process.argv[2],'--check'); assert.equal(readFileSync(target,'utf8'),output); }
console.log(`push-registration fixed source: ${cases.length} cases ${process.argv[2]}`);
