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

const require = createRequire(new URL('../../../../packages/backend-next/package.json', import.meta.url));
const ts = require('typescript');
const { Ajv } = require('ajv');
const pin = '8e07cf085adf7009583d234a208e30436f020e26';
const root = new URL('../../../../', import.meta.url);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const corpusBytes = readFileSync(new URL('./corpus.json', import.meta.url));
const { now, cases } = JSON.parse(corpusBytes);
const manifest = {};
const prefix = 'packages/backend/src/';
function source(path) {
	const bytes = execFileSync('git', ['show', `${pin}:${prefix}${path}`], { cwd: root });
	manifest[path] = hash(bytes);
	return ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
}
class ApiError extends Error {
	constructor({ code, id, message }) {
		super(message);
		Object.assign(this, { code, id });
	}
}
class IdentifiableError extends Error {
	constructor(id, message) {
		super(message);
		this.id = id;
	}
}
class EntityNotFoundError extends Error {}
class FixedDate extends Date {
	static now() { return now; }
}
const context = { ApiError, IdentifiableError, EntityNotFoundError, Date: FixedDate, In: values => values, ms: () => 3600000, MAX_NOTE_TEXT_LENGTH: 3000,
	async awaitAll(record) {
		return Object.fromEntries(await Promise.all(Object.entries(record).map(async ([key, value]) => [key, await value])));
	},
};
const evaluate = (str, bindings = {}) => vm.runInNewContext(ts.transpile(str, { target: ts.ScriptTarget.ES2022 }), { ...context, ...bindings });
function method(sf, name, binds = {}) {
	const member = sf.statements.find(ts.isClassDeclaration).members.find(node => node.name?.getText(sf) === name);
	assert(member?.body, name);
	return evaluate(`(async function(${member.parameters.map(p => p.getText(sf)).join(',')}) ${member.body.getText(sf)})`, binds);
}
const renote = source('misc/is-renote.ts');
for (const name of ['isRenote', 'isQuote']) {
	const declaration = renote.statements.find(node => ts.isFunctionDeclaration(node) && node.name.text === name);
	context[name] = evaluate(`(${declaration.getText(renote).replace('export ', '')})`);
}
const visible = method(source('core/entities/NoteEntityService.ts'), 'isVisibleForMe');
const serviceSource = source('core/NoteDraftService.ts');
const methods = Object.fromEntries(['get', 'create', 'update', 'delete', 'validate', 'schedule', 'clearSchedule'].map(name => [name, method(serviceSource, name)]));
const pack = method(source('core/entities/NoteDraftEntityService.ts'), 'pack');
const ajv = new Ajv({ useDefaults: true });
ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);
const handlers = {};
for (const op of ['create', 'update', 'delete', 'count']) {
	const sf = source(`server/api/endpoints/notes/drafts/${op}.ts`);
	const vars = sf.statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : []);
	const get = name => vars.find(node => node.name.getText(sf) === name).initializer.getText(sf);
	const meta = evaluate(`(${get('meta')})`);
	const schema = evaluate(`(${get('paramDef')})`);
	const ctor = sf.statements.find(ts.isClassDeclaration).members.find(ts.isConstructorDeclaration);
	const callback = ctor.body.statements.find(node => ts.isExpressionStatement(node) && ts.isCallExpression(node.expression) && node.expression.expression.kind === ts.SyntaxKind.SuperKeyword).expression.arguments[2];
	handlers[op] = { validate: ajv.compile(schema), make: function (binding) {
		return evaluate(`(function() { return ${callback.getText(sf)}; })`, { meta }).call(binding);
	}, access: { requireCredential: meta.requireCredential, prohibitMoved: meta.prohibitMoved, kind: meta.kind, limit: meta.limit } };
}
source('models/NoteDraft.ts');

const notes = Object.fromEntries(Object.entries({
	publicnote: {},
	quoted: { renoteId: 'publicnote', text: 'quote' },
	pure: { renoteId: 'publicnote', text: null },
	followers: { visibility: 'followers' },
	direct: { visibility: 'specified', visibleUserIds: ['viewer'] },
	channelnote: { channelId: 'closedchannel' },
}).map(([id, note]) => [id, { id, text: 'target', userId: 'author', userHost: null, cw: null, renoteId: null, replyId: null, fileIds: [], hasPoll: false, visibility: 'public', visibleUserIds: [], mentions: [], ...note }]));
const channels = Object.fromEntries(['openchannel', 'closedchannel', 'archived'].map(id => [id, {
	id, name: id, color: '#000000', isSensitive: false, allowRenoteToExternal: id !== 'closedchannel', userId: 'author', isArchived: id === 'archived',
}]));
const fileOwners = { filea: 'viewer', fileb: 'viewer', foreign: 'author' };
const matches = (row, where) => Object.entries(where).every(([key, value]) => row[key] === value);

function simulate(item) {
	const rows = new Map();
	const jobs = [];
	const errors = [];
	const tasks = [];
	let fail;
	let serial = 0;
	const events = [];
	function track(work) {
		const settled = work.catch(error => errors.push(error.message));
		tasks.push(settled);
		return work;
	}
	const repository = {
		async findOneBy(where) { return [...rows.values()].find(row => matches(row, where)) ?? null; },
		async countBy(where) { return [...rows.values()].filter(row => matches(row, where)).length; },
		async insertOne(row) {
			if (fail === 'insert') {
				throw Error('insert unavailable');
			}
			events.push('insert');
			rows.set(row.id, row);
			return row;
		},
		async delete(id) {
			events.push('delete');
			rows.delete(id);
		},
		createQueryBuilder() {
			let patch, criteria;
			return {
				update() { return this; },
				set(data) { patch = data; return this; },
				where(_query, filter) { criteria = filter; return this; },
				returning() { return this; },
				async execute() {
					events.push('update');
					const updated = { ...rows.get(criteria.id), ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) };
					rows.set(criteria.id, updated);
					return { raw: [updated] };
				},
				getCount: () => repository.countBy({ userId: criteria.meId }),
			};
		},
	};
	const service = {
		...methods,
		noteDraftsRepository: repository,
		roleService: { getUserPolicies: async () => ({ noteDraftLimit: item.draftLimit ?? 10, scheduledNoteLimit: item.scheduledLimit ?? 1 }) },
		idService: { gen: () => `draft${++serial}` },
		usersRepository: { findBy: async ({ id }) => id.filter(value => ['viewer', 'other', 'author'].includes(value)), findOneByOrFail: async () => ({ host: null }) },
		driveFilesRepository: { createQueryBuilder: () => {
			let ids;
			return {
				where(_query, { userId, fileIds }) { ids = fileIds.filter(id => fileOwners[id] === userId); return this; },
				orderBy() { return this; },
				setParameters() { return this; },
				getMany: async () => ids,
			};
		} },
		notesRepository: { findOneBy: async ({ id }) => notes[id] ?? null },
		channelsRepository: { findOneBy: async where => {
			const row = channels[where.id];
			return row && matches(row, where) ? row : null;
		} },
		blockingsRepository: { exists: async ({ where }) => item.blocking === true && where.blockerId === 'author' && where.blockeeId === 'viewer' },
		followingsRepository: { count: async () => item.following ? 1 : 0 },
		queueService: { postScheduledNoteQueue: {
			add(name, data, opts) {
				events.push('add');
				return track(Promise.resolve().then(() => {
					if (fail === 'schedule') {
						throw Error('add unavailable');
					}
					jobs.push({ name, data, opts });
				}));
			},
			async getJobs(states) {
				assert.deepEqual([...states], ['delayed', 'waiting', 'active']);
				events.push('clear');
				return jobs.map(job => ({ ...job, async remove() {
					if (fail === 'clear') {
						throw Error('remove unavailable');
					}
					jobs.splice(jobs.indexOf(job), 1);
				} }));
			},
		} },
	};
	service.noteEntityService = { isVisibleForMe: visible.bind(service) };
	// Observe the detached promises without changing the pinned method bodies.
	service.clearSchedule = id => {
		const work = track(methods.clearSchedule.call(service, id));
		return { then: next => track(work.then(next)) };
	};
	const packer = {
		pack,
		idService: { parse: () => ({ date: new Date(now) }) },
		channelsRepository: service.channelsRepository,
		userEntityService: { pack: async id => ({ id }) },
		driveFileEntityService: { packManyByIds: async ids => ids.map(id => ({ id, userId: fileOwners[id] })) },
		noteEntityService: { async pack(id, _me, options) {
			if (!notes[id]) {
				throw new EntityNotFoundError();
			}
			return { id, ...(options.detail ? { clippedCount: 0 } : {}) };
		} },
	};
	const endpoints = Object.fromEntries(Object.entries(handlers).map(([op, handler]) => [op, handler.make({ noteDraftService: service, noteDraftEntityService: packer, noteDraftsRepository: repository })]));
	return async function run() {
		const steps = [];
		const created = [];
		for (const step of item.steps) {
			fail = step.fail;
			events.length = 0;
			errors.length = 0;
			const input = structuredClone(step.input ?? {});
			if (input.draftId === '$last' || input.draftId === '$first') {
				input.draftId = input.draftId === '$last' ? created.at(-1) : created[0];
			}
			let result;
			let error;
			if (!handlers[step.op].validate(input)) {
				error = { code: 'INVALID_PARAM' };
			} else {
				try {
					result = await endpoints[step.op](input, { id: step.user ?? 'viewer' });
					if (result?.createdDraft) {
						created.push(result.createdDraft.id);
					}
				} catch (e) {
					error = { code: e.code ?? 'INTERNAL_ERROR', id: e.code ? e.id : undefined, message: e.code ? e.message : undefined };
				}
			}
			while (tasks.length) {
				await Promise.all(tasks.splice(0));
			}
			steps.push({ result, error, events: [...events], queueFailed: errors.length > 0, rows: [...rows.values()], jobs: structuredClone(jobs) });
		}
		return { name: item.name, steps };
	};
}

const observed = {
	pin, corpusSha256: hash(corpusBytes), sourceSha256: manifest,
	access: Object.fromEntries(Object.entries(handlers).map(([op, handler]) => [op, handler.access])),
	fixtures: { notes, channels, fileOwners },
	cases: await Promise.all(cases.map(item => simulate(item)())),
};
const path = new URL('./observations.json', import.meta.url);
const { cases: recordedCases, ...header } = observed;
const output = JSON.stringify(header, null, 2).slice(0, -2) + ',\n  "cases": [\n' + recordedCases.map(item =>
	'    {"name":' + JSON.stringify(item.name) + ',"steps":[\n' +
	item.steps.map(step => '      ' + JSON.stringify(step)).join(',\n') + '\n    ]}',
).join(',\n') + '\n  ]\n}\n';
if (process.argv.includes('--write')) {
	writeFileSync(path, output);
} else {
	assert.equal(readFileSync(path, 'utf8'), output);
}
console.log(`${cases.length} fixed cases / ${cases.reduce((count, item) => count + item.steps.length, 0)} steps`);
