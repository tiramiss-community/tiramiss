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
const require = createRequire(new URL('../../../../packages/backend-next/package.json', import.meta.url));
const ts = require('typescript');
const { Ajv } = require('ajv');
const { DataSource, EntitySchema } = require('typeorm');
const root = new URL('../../../../', import.meta.url).pathname;
assert(['--write', '--check'].includes(process.argv[2]));
const pin = '8e07cf085adf7009583d234a208e30436f020e26';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const manifest = [];
class ApiError extends Error { constructor(meta) { super(meta.message); this.code = meta.code; this.id = meta.id; } }
const globals = { ApiError, counter: 0, nodeId: '0000' };
function source(path) {
 const bytes = execFileSync('git', ['-C', root, 'show', `${pin}:${path}`]);
 manifest.push({ path, sha256: sha(bytes), gitBlob: execFileSync('git', ['-C', root, 'rev-parse', `${pin}:${path}`]).toString().trim() });
 return ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
}
function evaluate(text) { return vm.runInNewContext(ts.transpile(`(${text})`, { target: ts.ScriptTarget.ES2022 }), globals); }
function compile(node, sf) { return evaluate(`${node.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) ? 'async ' : ''}function(${node.parameters.map(p => p.getText(sf)).join(',')})${node.body.getText(sf)}`); }
function variable(sf, name) { return sf.statements.flatMap(n => ts.isVariableStatement(n) ? [...n.declarationList.declarations] : []).find(n => n.name.getText(sf) === name); }
function methods(sf, name) { return Object.fromEntries(sf.statements.find(n => ts.isClassDeclaration(n) && n.name?.text === name).members.filter(ts.isMethodDeclaration).map(n => [n.name.getText(sf), compile(n, sf)])); }
const aidx = source('packages/backend/src/misc/id/aidx.ts');
for (const name of ['TIME2000', 'TIME_LENGTH', 'NOISE_LENGTH']) { globals[name] = evaluate(variable(aidx, name).initializer.getText(aidx)); }
for (const name of ['getTime', 'getNoise', 'genAidx', 'parseAidx']) { globals[name] = compile(aidx.statements.find(n => n.name?.getText(aidx) === name), aidx); }
const ids = methods(source('packages/backend/src/core/IdService.ts'), 'IdService');
const pagination = methods(source('packages/backend/src/core/QueryService.ts'), 'QueryService');
const noteSource = source('packages/backend/src/core/entities/NoteEntityService.ts');
const noteMethods = methods(noteSource, 'NoteEntityService');
for (const name of ['isPureRenote', 'getAppearNoteIds', 'nullIfEntityNotFound']) { globals[name] = compile(noteSource.statements.find(n => n.name?.getText(noteSource) === name), noteSource); }
const timeSource = source('packages/backend/src/misc/should-hide-note-by-time.ts');
globals.shouldHideNoteByTime = compile(timeSource.statements.find(ts.isFunctionDeclaration), timeSource);
globals.awaitAll = async values => Object.fromEntries(await Promise.all(Object.entries(values).map(async ([k,v]) => [k, await v])));
globals.In = require('typeorm').In;
globals.EntityNotFoundError = require('typeorm').EntityNotFoundError;
const sf = source('packages/backend/src/server/api/endpoints/drive/files/attached-notes.ts');
const ctor = sf.statements.find(ts.isClassDeclaration).members.find(ts.isConstructorDeclaration);
const callback = ctor.body.statements.find(n => ts.isExpressionStatement(n) && ts.isCallExpression(n.expression) && n.expression.expression.kind === ts.SyntaxKind.SuperKeyword).expression.arguments[2];
globals.meta = evaluate(variable(sf, 'meta').initializer.getText(sf));
const handle = compile(callback, sf);
const ajv = new Ajv({ useDefaults: true });
ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);
const validate = ajv.compile(evaluate(variable(sf, 'paramDef').initializer.getText(sf)));
const bytes = readFileSync(new URL('./corpus.json', import.meta.url));
const corpus = JSON.parse(bytes);
const column = (type = String, nullable = true) => ({ type, nullable });
const base = corpus.notes[0];
const arrays = new Set(['fileIds','visibleUserIds','mentions','tags','emojis','reactionAndUserPairCache']);
const integers = new Set(['renoteCount','repliesCount','clippedCount']);
const booleans = new Set(['localOnly','hasPoll']);
const columns = Object.fromEntries(Object.keys(base).map(key => [key, key === 'id' ? { type: String, primary: true } : arrays.has(key) ? { type: 'varchar', array: true } : key === 'reactions' ? { type: 'jsonb' } : column(integers.has(key) ? Number : booleans.has(key) ? Boolean : String)]));
const schemas = [new EntitySchema({ name: 'File', tableName: 'drive_file', columns: { id: { type: String, primary: true }, userId: column() } }), new EntitySchema({ name: 'Note', tableName: 'note', columns })];
const db = { type: 'postgres', host: '127.0.0.1', port: Number(process.env.BACKEND_NEXT_TEST_DB_PORT ?? 55432), username: 'postgres', password: 'foundation-test-only' };
const admin = new DataSource({ ...db, database: 'backend_next_test' });
const name = `drive508_${randomUUID().replaceAll('-', '')}`;
let data;
const cases = [];
await admin.initialize();
try {
 await admin.query(`CREATE DATABASE "${name}"`);
 data = new DataSource({ ...db, database: name, entities: schemas, synchronize: true, invalidWhereValuesBehavior: { undefined: 'ignore' } });
 await data.initialize();
 const files = data.getRepository('File');
 const notes = data.getRepository('Note');
 await files.insert(corpus.files);
 await notes.insert(corpus.notes);
 const author = id => ({ id, requireSigninToViewContents: false, makeNotesFollowersOnlyBefore: id === 'followers' ? -1 : null, makeNotesHiddenBefore: id === 'hidden' ? -1 : null });
 const receiver = { ...noteMethods,
  meta: { enableReactionsBuffering: false, ugcVisibilityForVisitor: 'all' },
  idService: { gen: time => ids.gen.call({ method: 'aidx' }, time), parse: id => ids.parse.call({ method: 'aidx' }, id) },
  driveFilesRepository: files, notesRepository: notes,
  queryService: { ...pagination, idService: { gen: time => ids.gen.call({ method: 'aidx' }, time) } },
  roleService: { async isModerator(me) { return me.id === 'mod'; } },
  noteLoader: { load: id => notes.findOneByOrFail({ id }) },
  reactionService: { decodeReaction: () => ({ name: null }), convertLegacyReactions: r => r, convertLegacyReaction: r => r },
  reactionsBufferingService: { mergeReactions: (a,b) => ({ ...a, ...b }) },
  customEmojiService: { prefetchEmojis: async () => {}, populateEmojis: () => ({}), parseEmojiStr: () => ({ name: null, host: null }) },
  userEntityService: { pack: async id => author(typeof id === 'string' ? id : id.id), packMany: async users => users.map(u => author(typeof u === 'string' ? u : u.id)) },
  driveFileEntityService: { packManyByIdsMap: async ids => new Map(ids.filter(id => corpus.files.some(f => f.id === id)).map(id => [id, { id }])), packManyByIds: async ids => ids.filter(id => corpus.files.some(f => f.id === id)).map(id => ({ id })) },
  cacheService: { userFollowingsCache: { fetch: async id => Object.fromEntries(corpus.followings.filter(f => f.followerId === id).map(f => [f.followeeId, {}])) } },
  pollsRepository: { findOneByOrFail: async ({noteId}) => corpus.polls.find(p => p.noteId === noteId) },
  pollVotesRepository: { findBy: async ({noteId,userId}) => corpus.votes.filter(v => v.noteId === noteId && v.userId === userId) },
  noteReactionsRepository: { findBy: async () => [] },
 };
 receiver.noteEntityService = receiver;
 for (const c of corpus.cases) {
  const input = structuredClone(c.input);
  if (!validate(input)) { cases.push({ id: c.id, error: { code: 'INVALID_PARAM' } }); continue; }
  try { cases.push({ id: c.id, result: await handle.call(receiver, input, { id: c.actor }) }); }
  catch(error) { if (!(error instanceof ApiError)) throw error; cases.push({ id: c.id, error: { code: error.code, id: error.id } }); }
 }
 const output = JSON.stringify({ upstreamCommit: pin, database: 'isolated PostgreSQL; actual TypeORM QueryBuilder', corpusSha256: sha(bytes), manifest, doubles: ['UserLite returns id and three author visibility settings; HTTP compares remaining author JSON separately', 'DriveFile pack returns id only; HTTP compares full existing DriveFile projection separately', 'RoleService and following cache use corpus moderator/following facts', 'Emoji/reaction-buffer services are empty or identity for this corpus; poll dependencies use corpus rows', 'AIDX nodeId/counter fixed; date corpus avoids ties; no upstream full HTTP server or common gate'], cases }, null, 2) + '\n';
 const target = new URL('./observations.json', import.meta.url);
 if (process.argv[2] === '--write') { writeFileSync(target, output); }
 else { assert.equal(readFileSync(target, 'utf8'), output); }
 console.log(`drive-attached-notes source: ${cases.length} cases on PostgreSQL ${process.argv[2]}`);
} finally {
 if (data?.isInitialized) { await data.destroy(); }
 await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
 await admin.destroy();
}
