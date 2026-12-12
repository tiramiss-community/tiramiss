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
const revision = '8e07cf085adf7009583d234a208e30436f020e26';
const root = new URL('../../../../', import.meta.url);
const inputs = {};
const url = 'https://example.test';
function source(path) {
	const bytes = execFileSync('git', ['show', `${revision}:packages/backend/src/${path}`], { cwd: root });
	inputs[path] = createHash('sha256').update(bytes).digest('hex');
	return ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
}
class IdentifiableError extends Error {
	constructor(id, message) {
		super(message);
		this.id = id;
	}
}
const apiErrorSource = source('server/api/error.ts');
const apiErrorClass = apiErrorSource.statements.find(ts.isClassDeclaration);
const ApiError = vm.runInNewContext(ts.transpile(`(${apiErrorClass.getText(apiErrorSource).replace(/^export /, '')})`));
const bindings = { IdentifiableError, ApiError, randomUUID: () => 'uuid', deepClone: structuredClone, Not: value => ({ not: value }), IsNull: () => null };
const evaluate = (value, extra = {}) => vm.runInNewContext(ts.transpile(value, { target: ts.ScriptTarget.ES2022 }), { ...bindings, ...extra });
function method(sf, className, name, extra) {
	const cls = sf.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === className);
	const member = cls.members.find(node => ts.isMethodDeclaration(node) && node.name.getText(sf) === name);
	assert(member?.body, name);
	const async = member.modifiers?.some(mod => mod.kind === ts.SyntaxKind.AsyncKeyword);
	return evaluate(`(${async ? 'async ' : ''}function(${member.parameters.map(param => param.getText(sf)).join(',')}) ${member.body.getText(sf)})`, extra);
}
function declaration(sf, name) {
	const variables = sf.statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : []);
	return variables.find(node => node.name.getText(sf) === name).initializer.getText(sf);
}
const pinSource = source('core/NotePiningService.ts');
const service = Object.fromEntries(['addPinned', 'removePinned', 'deliverPinnedChange'].map(name => [name, method(pinSource, 'NotePiningService', name)]));
const renderSource = source('core/activitypub/ApRendererService.ts');
const contextSource = source('core/activitypub/misc/contexts.ts');
const CONTEXT = evaluate(`(() => {
	${contextSource.statements.filter(ts.isVariableStatement).map(node => node.getText(contextSource).replace(/^export /, '')).join('\n')}
	return CONTEXT;
})()`);
const renderer = Object.fromEntries(['renderAdd', 'renderRemove', 'addContext'].map(name => [name, method(renderSource, 'ApRendererService', name, { CONTEXT })]));
const recipientSource = source('core/activitypub/ApDeliverManagerService.ts');
const execute = method(recipientSource, 'DeliverManager', 'execute', { isFollowers: recipe => recipe.type === 'Followers', isDirect: recipe => recipe.type === 'Direct' });
const relaySource = source('core/RelayService.ts');
const relay = method(relaySource, 'RelayService', 'deliverToRelays');
const getAcceptedRelays = method(relaySource, 'RelayService', 'getAcceptedRelays');
const ajv = new Ajv({ useDefaults: true });
ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);
const endpoints = {};
for (const operation of ['pin', 'unpin']) {
	const sf = source(`server/api/endpoints/i/${operation}.ts`);
	const meta = evaluate(`(${declaration(sf, 'meta')})`);
	const validate = ajv.compile(evaluate(`(${declaration(sf, 'paramDef')})`));
	const ctor = sf.statements.find(ts.isClassDeclaration).members.find(ts.isConstructorDeclaration);
	const callback = ctor.body.statements.find(node => ts.isExpressionStatement(node) && ts.isCallExpression(node.expression) && node.expression.expression.kind === ts.SyntaxKind.SuperKeyword).expression.arguments[2];
	endpoints[operation] = {
		meta, validate, bind: binding => evaluate(`(function() { return ${callback.getText(sf)}; })`, { meta }).call(binding),
	};
}

const visibility = (name, extra = {}) => ({ visibility: name, ...extra });
const cases = [
	{ name: 'add-public' },
	{ name: 'add-home', note: visibility('home') },
	{ name: 'add-followers', note: visibility('followers') },
	{ name: 'add-specified', note: visibility('specified') },
	{ name: 'add-local-only', note: { localOnly: true } },
	{ name: 'add-remote', host: 'remote.test' },
	{ name: 'add-foreign', note: { userId: 'other' } },
	{ name: 'add-unknown', missing: true, limit: 0 },
	{ name: 'add-duplicate', initial: ['note'] },
	{ name: 'add-duplicate-at-limit', initial: ['note'], limit: 1 },
	{ name: 'add-other-at-limit', initial: ['othernote'], limit: 1 },
	{ name: 'add-zero-limit', limit: 0 },
	{ name: 'add-invalid-id', input: { noteId: 'a-b' } },
	{ name: 'add-absent-id', input: {} },
	{ name: 'remove-public', operation: 'unpin', initial: ['note'] },
	{ name: 'remove-home', operation: 'unpin', initial: ['note'], note: visibility('home') },
	{ name: 'remove-unpinned', operation: 'unpin' },
	{ name: 'remove-local-only', operation: 'unpin', initial: ['note'], note: { localOnly: true } },
	{ name: 'remove-followers', operation: 'unpin', initial: ['note'], note: visibility('followers') },
	{ name: 'remove-specified', operation: 'unpin', initial: ['note'], note: visibility('specified') },
	{ name: 'remove-remote', operation: 'unpin', initial: ['note'], host: 'remote.test' },
	{ name: 'remove-foreign', operation: 'unpin', note: { userId: 'other' } },
	{ name: 'remove-unknown', operation: 'unpin', missing: true },
	{ name: 'remove-before-commit', operation: 'unpin', initial: ['note'], pauseDelete: true },
	{ name: 'parallel-over-limit', parallel: true, limit: 1 },
];
async function run(item) {
	const { operation = 'pin', initial = [], limit = 2, host = null } = item;
	const input = item.input ?? { noteId: 'note' };
	const endpoint = endpoints[operation];
	if (!endpoint.validate(input)) {
		return { error: 'INVALID_PARAM' };
	}

	const actor = { id: 'author', host };
	const notes = [
		{ id: 'note', userId: actor.id, localOnly: false, visibility: 'public', ...item.note },
		{ id: 'othernote', userId: actor.id, localOnly: true, visibility: 'public' },
	];
	const pins = initial.map(noteId => ({ userId: actor.id, noteId }));
	const activities = [];
	const tasks = [];
	const events = [];
	const deletion = Promise.withResolvers();
	const matches = (row, where) => Object.entries(where).every(([key, value]) => typeof value === 'object' && value !== null ? row[key] !== value.not : row[key] === value);
	const userEntityService = {
		isLocalUser: user => user.host === null,
		genLocalUserUri: id => `${url}/users/${id}`,
		async pack(id, viewer, options) {
			events.push('pack');
			assert.equal(options.schema, 'MeDetailed');
			assert.equal(viewer.id, id);
			return { id, pinnedNoteIds: pins.map(pin => pin.noteId).reverse() };
		},
	};
	const binding = {
		...service, config: { url }, userEntityService,
		usersRepository: { findOneBy: async () => actor },
		notesRepository: { findOneBy: async where => item.missing ? null : notes.find(note => matches(note, where)) ?? null },
		userNotePiningsRepository: {
			findBy: async where => pins.filter(pin => matches(pin, where)),
			insert: async row => { pins.push(row); events.push('insert'); },
			delete: where => {
				const done = async () => {
					if (item.pauseDelete) {
						await deletion.promise;
					}
					const survivors = pins.filter(pin => !matches(pin, where));
					pins.splice(0, pins.length, ...survivors);
					events.push('delete');
				};
				tasks.push(done());
			},
		},
		roleService: { getUserPolicies: async () => ({ pinLimit: limit }) },
		idService: { gen: () => 'pinid' },
		apRendererService: { ...renderer, userEntityService, config: { url }, attachLdSignature: async object => ({ ...object, signature: '$relay-signature' }) },
		apDeliverManagerService: {
			deliverToFollowers: (user, activity) => {
				events.push('followers');
				tasks.push(execute.call({
					actor: user, activity, recipes: [{ type: 'Followers' }],
					followingsRepository: { find: async ({ where }) => [
						{ followeeId: 'author', followerHost: 'peer.test', followerSharedInbox: '/inbox/shared', followerInbox: '/inbox/one' },
						{ followeeId: 'author', followerHost: 'peer.test', followerSharedInbox: '/inbox/shared', followerInbox: '/inbox/two' },
						{ followeeId: 'author', followerHost: 'peer.test', followerSharedInbox: null, followerInbox: '/inbox/individual' },
						{ followeeId: 'author', followerHost: null, followerSharedInbox: null, followerInbox: '/inbox/local' },
					].filter(row => matches(row, where)) },
					queueService: { deliverMany: async (_user, content, inboxes) => {
						for (const [to, shared] of inboxes) {
							activities.push({ to, shared, content });
						}
					} },
				}));
			},
		},
		relayService: {
			deliverToRelays: (user, activity) => {
				events.push('relay');
				tasks.push(relay.call({
					getAcceptedRelays, relaysCache: { fetch: read => read() },
					relaysRepository: { findBy: async where => ['accepted', 'requesting', 'rejected'].map(status => ({ status, inbox: `/inbox/${status}` })).filter(row => matches(row, where)) },
					apRendererService: binding.apRendererService,
					queueService: { deliver: (_user, content, to, shared) => activities.push({ to, shared, content }) },
				}, user, activity));
			},
		},
	};
	const originalDeliver = binding.deliverPinnedChange.bind(binding);
	binding.deliverPinnedChange = (...args) => { tasks.push(originalDeliver(...args)); };
	const call = endpoint.bind({ userEntityService, notePiningService: binding });
	let response;
	try {
		response = item.parallel ? await Promise.all([call(input, actor), call({ noteId: 'othernote' }, actor)]) : await call(input, actor);
	} catch (error) {
		response = { error: { code: error.code, id: error.id, kind: error.kind, message: error.message } };
	}
	const beforeRelease = [...events];
	deletion.resolve();
	for (let i = 0; i < tasks.length; i++) {
		await tasks[i];
	}
	return { response, saved: pins.map(pin => pin.noteId).reverse(), ...(item.pauseDelete && { beforeRelease }), activities: activities.sort((a, b) => a.to.localeCompare(b.to)) };
}

const results = {};
for (const item of cases) {
	results[item.name] = { input: item, observation: await run(item) };
}
const value = JSON.stringify({
	revision, inputs, context: CONTEXT,
	endpointMeta: Object.fromEntries(Object.entries(endpoints).map(([name, endpoint]) => [name, endpoint.meta])),
	cases: results,
}, (key, value) => key === '@context' ? '$context' : value, 2) + '\n';
const output = new URL('./observations.json', import.meta.url);
if (process.argv.includes('--check')) {
	assert.equal(readFileSync(output, 'utf8'), value);
} else {
	writeFileSync(output, value);
}
console.log(`Observed ${cases.length} fixed-source pin cases`);
