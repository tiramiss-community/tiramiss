/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { DataSource, IsNull, Not, LessThan, QueryFailedError } from '../../../../packages/backend-next/node_modules/typeorm/index.js';
import { MiUser, MiNote, MiNoteFavorite, MiNoteReaction, MiUserNotePining } from '../../../../packages/backend-upstream/built/exports/entities.js';
import { createDataSource } from '../../../../packages/backend-next/built/platform/database/data-source.js';
import { migrateDatabase } from '../../../../packages/backend-next/built/platform/database/migrate.js';
import { baseQueueOptions, baseWorkerOptions } from '../../../../packages/backend-next/built/platform/job-queue/connection.js';
const require = createRequire(new URL('../../../../packages/backend-next/package.json', import.meta.url));
const ts = require('typescript');
const { Redis } = require('ioredis');
const { Queue, Worker } = require('bullmq');
const root = new URL('../../../../', import.meta.url);
const pin = '8e07cf085adf7009583d234a208e30436f020e26';
const path = 'packages/backend/src/queue/processors/CleanRemoteNotesProcessorService.ts';
const bytes = execFileSync('git', ['show', `${pin}:${path}`], { cwd: root });
const source = ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
const cls = source.statements.find(ts.isClassDeclaration);
const methods = ['process', 'computeProgress'].map(name => cls.members.find(member => member.name?.getText(source) === name).getText(source).replaceAll(/@bindThis\s*/g, ''));
const corpusBytes = readFileSync(new URL('./corpus.json', import.meta.url));
const corpus = JSON.parse(corpusBytes);
const hash = value => createHash('sha256').update(value).digest('hex');
let now = 2000000000000;
class FixedDate extends Date { static now() { return now; } }
const prototype = vm.runInNewContext(ts.transpile(`(class { ${methods.join('\n')} }).prototype`, { target: ts.ScriptTarget.ES2022 }), {
 Date: FixedDate, performance: { now: () => 0 }, process: { env: { NODE_ENV: 'test' } },
 IsNull, Not, LessThan, QueryFailedError, CURSOR_REDIS_KEY: 'cleanRemoteNotes:cursor', CURSOR_ORIGIN: '0',
});
const config = { host: '127.0.0.1', port: Number(process.env.BACKEND_NEXT_TEST_DB_PORT ?? 55432), database: 'backend_next_test', username: 'postgres', password: 'foundation-test-only', extra: { statement_timeout: 50 } };
const admin = await new DataSource({ type: 'postgres', ...config, extra: {} }).initialize();
const name = `remote_source_${randomUUID().replaceAll('-', '')}`;
await admin.query(`CREATE DATABASE "${name}"`);
config.database = name;
const redisConfig = { host: '127.0.0.1', port: Number(process.env.BACKEND_NEXT_TEST_REDIS_PORT ?? 56379), prefix: name, keyPrefix: `${name}:` };
const redis = new Redis(redisConfig);
const queue = new Queue('system', baseQueueOptions(redisConfig, 'system', 5000));
let db;
let worker;
const result = { upstreamCommit: pin, corpusSha256: hash(corpusBytes), source: { path, sha256: hash(bytes), gitBlob: execFileSync('git', ['rev-parse', `${pin}:${path}`], { cwd: root }).toString().trim() }, cases: [], schedule: {}, worker: {} };
try {
 await migrateDatabase({ ...config, extra: {} });
 db = await createDataSource(config).initialize();
 const notes = db.getRepository(MiNote);
 await db.getRepository(MiUser).insert([{ id: 'local', username: 'local', usernameLower: 'local' }, { id: 'remote', username: 'remote', usernameLower: 'remote', host: 'remote.test' }]);
 for (const item of corpus.cases) {
  now = 2000000000000;
  await db.query('DROP TABLE IF EXISTS cleanup_restrict');
  await db.query('DROP TRIGGER IF EXISTS cleanup_failure ON note');
  await db.query('TRUNCATE note CASCADE');
  await redis.del('cleanRemoteNotes:cursor');
  if (item.cursor) await redis.set('cleanRemoteNotes:cursor', item.cursor);
  for (const row of item.notes) {
   await notes.insert({ visibility: 'public', id: row.id, userId: row.local ? 'local' : 'remote', userHost: row.local ? null : 'remote.test', replyId: row.replyId ?? null, renoteId: row.renoteId ?? null, clippedCount: row.clip ? 1 : 0, pageCount: row.page ? 1 : 0 });
   if (row.pin) await db.getRepository(MiUserNotePining).insert({ id: row.id, userId: 'local', noteId: row.id });
   if (row.favorite) await db.getRepository(MiNoteFavorite).insert({ id: row.id, userId: 'local', noteId: row.id });
   if (row.localReaction || row.remoteReaction) await db.getRepository(MiNoteReaction).insert({ id: row.id, userId: row.localReaction ? 'local' : 'remote', noteId: row.id, reaction: 'a' });
  }
  let timeouts = item.timeouts ?? 0;
  const limits = [];
  const writes = [];
  const meta = { enableRemoteNotesCleaning: item.enabled ?? true, remoteNotesCleaningExpiryDaysForEachNotes: 90, remoteNotesCleaningMaxProcessingDurationInMinutes: item.maxDuration ?? 60 };
  let injected = false;
  const repository = Object.create(notes);
  repository.delete = async ids => {
   if (!injected && item.race) {
    injected = true;
    if (item.race === 'favorite') await db.getRepository(MiNoteFavorite).insert({ id: 'race', userId: 'local', noteId: ids[0] });
    if (item.race === 'reply') await notes.insert({ visibility: 'public', id: '800', userId: 'local', replyId: ids[0] });
    if (item.race === 'restrict') { await db.query('CREATE TABLE cleanup_restrict (id text REFERENCES note(id) ON DELETE RESTRICT)'); await db.query('INSERT INTO cleanup_restrict VALUES ($1)', [ids[0]]); }
    if (item.race === 'database') { await db.query("CREATE OR REPLACE FUNCTION cleanup_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected'; END $$"); await db.query('CREATE TRIGGER cleanup_failure BEFORE DELETE ON note FOR EACH STATEMENT EXECUTE FUNCTION cleanup_fail()'); }
   }
   const deleted = await notes.delete(ids);
   if (item.stopAfterBatch) now += 3600000;
   if (item.disableAfterBatch) meta.enableRemoteNotesCleaning = false;
   return deleted;
  };
  const database = Object.create(db);
  database.createQueryBuilder = (...args) => {
   const query = db.createQueryBuilder(...args);
   const getRawMany = query.getRawMany.bind(query);
   query.getRawMany = async () => {
    const queryText = query.getQuery();
    limits.push(Number(/LIMIT (\d+)/.exec(queryText)?.[1]));
    if (timeouts-- > 0) query.addSelect('(SELECT pg_sleep(0.2))', 'injected_delay');
    return getRawMany();
   };
   return query;
  };
  const original = Object.assign(Object.create(prototype), { meta, notesRepository: repository, db: database,
   redisClient: { get: key => redis.get(key), set: async (key, value) => { writes.push(value); return redis.set(key, value); }, del: async key => { writes.push(null); return redis.del(key); } },
   idService: { gen: () => corpus.newestLimit, parse: id => ({ date: new Date(Number(id)) }) }, logger: { info() {}, warn() {}, succ() {} },
  });
  let outcome;
  try { outcome = await original.process({ log() {}, updateProgress() {} }); } catch (error) { outcome = { errorCode: error.driverError?.code ?? error.code ?? error.name }; }
  result.cases.push({ id: item.id, outcome, writes, limits, cursor: await redis.get('cleanRemoteNotes:cursor'), rows: await notes.find({ select: { id: true, replyId: true, renoteId: true }, order: { id: 'ASC' } }), favorites: await db.getRepository(MiNoteFavorite).count() });
 }
 await db.query('DROP TABLE IF EXISTS cleanup_restrict');
 await db.query('DROP TRIGGER IF EXISTS cleanup_failure ON note');
 // Execute literal scheduler registration from QueueService's constructor, filtered to this owned job.
 const queueBytes = execFileSync('git', ['show', `${pin}:packages/backend/src/core/QueueService.ts`], { cwd: root }).toString();
 const queueAst = ts.createSourceFile('QueueService.ts', queueBytes, ts.ScriptTarget.Latest, true);
 const definitions = queueAst.statements.find(node => ts.isVariableStatement(node) && node.declarationList.declarations.some(decl => decl.name.getText(queueAst) === 'REPEATABLE_SYSTEM_JOB_DEF'));
 const initializer = definitions.declarationList.declarations.find(decl => decl.name.getText(queueAst) === 'REPEATABLE_SYSTEM_JOB_DEF').initializer.getText(queueAst);
 const def = vm.runInNewContext(initializer).find(def => def.name === 'cleanRemoteNotes');
 const constructor = queueAst.statements.find(ts.isClassDeclaration).members.find(ts.isConstructorDeclaration);
 const registration = constructor.body.statements.find(ts.isForOfStatement).getText(queueAst);
 const pending = [];
 const register = vm.runInNewContext(ts.transpile(`(function () { ${registration} })`, { target: ts.ScriptTarget.ES2022 }), { REPEATABLE_SYSTEM_JOB_DEF: [def] });
 register.call({ systemQueue: { upsertJobScheduler(...args) { const work = queue.upsertJobScheduler(...args); pending.push(work); return work; } } });
 await Promise.all(pending);
 result.schedulerSource = { path: 'packages/backend/src/core/QueueService.ts', sha256: hash(queueBytes), gitBlob: execFileSync('git', ['rev-parse', `${pin}:packages/backend/src/core/QueueService.ts`], { cwd: root }).toString().trim() };
 const scheduled = await queue.getJobSchedulers();
 result.schedule = { name: scheduled[0].name, pattern: scheduled[0].pattern, template: scheduled[0].template };
 await queue.removeJobScheduler(def.name);
 await db.query('TRUNCATE note CASCADE');
 await notes.insert({ visibility: 'public', id: '100', userId: 'remote', userHost: 'remote.test' });
 const workerProcessor = Object.assign(Object.create(prototype), { meta: { enableRemoteNotesCleaning: true, remoteNotesCleaningExpiryDaysForEachNotes: 90, remoteNotesCleaningMaxProcessingDurationInMinutes: 60 }, notesRepository: notes, db, redisClient: redis,
  idService: { gen: () => '900', parse: id => ({ date: new Date(Number(id)) }) }, logger: { info() {}, warn() {}, succ() {} } });
 worker = new Worker('system', job => workerProcessor.process(job), baseWorkerOptions(redisConfig, 'system', 5000));
 await worker.waitUntilReady();
 const job = await queue.add('cleanRemoteNotes', {});
 for (let i = 0; i < 200 && await job.getState() !== 'completed'; i++) await new Promise(resolve => setTimeout(resolve, 10));
 result.worker = { state: await job.getState(), rows: await notes.count(), cursor: await redis.get('cleanRemoteNotes:cursor') };
 assert.equal(result.worker.state, 'completed');
 const output = JSON.stringify(result, null, 2) + '\n';
 if (process.argv[2]) writeFileSync(process.argv[2], output);
 else assert.deepEqual(JSON.parse(output), JSON.parse(readFileSync(new URL('./observations.json', import.meta.url))));
 console.log(`Pinned remote cleanup method / real PG + Redis / ${result.cases.length} cases / BullMQ worker: PASS`);
} finally {
 await worker?.close(); await queue.obliterate({ force: true }); await queue.close(); await redis.quit(); await db?.destroy();
 await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`); await admin.destroy();
}
