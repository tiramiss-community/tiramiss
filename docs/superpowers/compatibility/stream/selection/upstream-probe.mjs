/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { EventEmitter } from 'node:events';

const repository = process.env.UPSTREAM_ROOT;
if (!repository) {
	throw new Error('Set UPSTREAM_ROOT to a checkout containing the pinned Git objects');
}
const sha = '8e07cf085adf7009583d234a208e30436f020e26';
const sourceRoot = 'packages/backend/src/';
const requireRoot = createRequire(path.join(process.env.REPOSITORY_ROOT ?? process.cwd(), 'package.json'));
const ts = requireRoot('typescript');
const observed = [];
const blobs = new Map();
const modules = new Map();
const timers = new Map();
const fixedNow = Date.parse('2026-11-07T00:00:00.000Z');

class FixedDate extends Date {
	constructor(...args) {
		super(...(args.length ? args : [fixedNow]));
	}

	static now() {
		return fixedNow;
	}
}

class EmptyService {}

function source(relative) {
	const full = sourceRoot + relative;
	if (!blobs.has(full)) {
		const text = execFileSync('git', ['-C', repository, 'show', `${sha}:${full}`], { encoding: 'utf8' });
		const blob = execFileSync('git', ['-C', repository, 'rev-parse', `${sha}:${full}`], { encoding: 'utf8' }).trim();
		blobs.set(full, { text, blob });
	}
	return blobs.get(full).text;
}

const actualFiles = new Set([
	'decorators.ts',
	'misc/normalize-for-search.ts',
	'misc/is-renote.ts',
	'misc/is-instance-muted.ts',
	'misc/is-user-related.ts',
	'misc/is-channel-related.ts',
	'misc/clone.ts',
	'misc/should-hide-note-by-time.ts',
	'server/api/stream/channel.ts',
	'server/api/stream/NoteStreamingHidingService.ts',
	'server/api/stream/channels/user-list.ts',
	'server/api/stream/channels/role-timeline.ts',
	'server/api/stream/channels/antenna.ts',
]);

function load(relative, customSource) {
	if (!customSource && modules.has(relative)) {
		return modules.get(relative).exports;
	}
	const module = { exports: {} };
	if (!customSource) {
		modules.set(relative, module);
	}
	const compiled = ts.transpileModule(customSource ?? source(relative), {
		compilerOptions: {
			target: ts.ScriptTarget.ES2022,
			module: ts.ModuleKind.CommonJS,
			experimentalDecorators: true,
			emitDecoratorMetadata: false,
		},
	}).outputText;
	const localRequire = (specifier) => {
		if (specifier === '@nestjs/common') {
			return { Inject: () => () => {}, Injectable: () => () => {}, Scope: { TRANSIENT: 'transient' } };
		}
		if (specifier === '@nestjs/core') {
			return { ContextIdFactory: { create: () => ({}) }, ModuleRef: EmptyService, REQUEST: Symbol('request') };
		}
		if (specifier === '@/di-symbols.js') {
			return { DI: {} };
		}
		if (specifier === 'xev') {
			return { __esModule: true, default: EventEmitter };
		}
		if (specifier === 'events') {
			return { EventEmitter };
		}
		if (specifier === 'promise-limit') {
			return () => (fn) => Promise.resolve().then(fn);
		}
		if (specifier === '@/misc/json-value.js') {
			return { isJsonObject: (x) => x !== null && typeof x === 'object' && !Array.isArray(x) };
		}
		let resolved = specifier.startsWith('@/')
			? specifier.slice(2)
			: specifier.startsWith('.')
				? path.posix.normalize(path.posix.join(path.posix.dirname(relative), specifier))
				: null;
		resolved = resolved?.replace(/\.js$/, '.ts');
		if (actualFiles.has(resolved)) {
			return load(resolved);
		}
		return new Proxy({}, { get: (_target, key) => (key === '__esModule' ? false : EmptyService) });
	};
	const context = {
		module,
		exports: module.exports,
		require: localRequire,
		console,
		Date: FixedDate,
		Set,
		Map,
		Object,
		Promise,
		JSON,
		Reflect,
		Symbol,
		URL,
		Buffer,
		setInterval: (callback, milliseconds) => {
			const token = {};
			timers.set(token, { callback, milliseconds });
			return token;
		},
		clearInterval: token => {
			timers.delete(token);
		},
	};
	vm.runInNewContext(compiled, context, { filename: relative });
	return module.exports;
}

// Extract only literal methods from the pinned source, retaining their original bodies.
const entityFile = 'core/entities/NoteEntityService.ts';
const entityAst = ts.createSourceFile(entityFile, source(entityFile), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const entityClass = entityAst.statements.find((s) => ts.isClassDeclaration(s) && s.name?.text === 'NoteEntityService');
const entityMembers = entityClass.members
	.filter((m) => ['shouldHideNote', 'hideNote'].includes(m.name?.getText(entityAst)))
	.map((m) => m.getText(entityAst))
	.join('\n');
const EntityOracle = load(
	'entity-oracle.ts',
	`import {bindThis} from '@/decorators.js';\nimport {shouldHideNoteByTime} from '@/misc/should-hide-note-by-time.js';\nexport class EntityOracle { ${entityMembers} }`,
).EntityOracle;
const Hiding = load('server/api/stream/NoteStreamingHidingService.ts').NoteStreamingHidingService;
const copy = (x) => JSON.parse(JSON.stringify(x));

function facts(overrides = {}) {
	return {
		user: { id: 'viewer', isHibernated: false },
		following: { author: { withReplies: false } },
		followingChannels: [],
		mutingChannels: [],
		mutedInstances: [],
		muting: [],
		blockingMe: [],
		renoteMuting: [],
		ugc: 'all',
		policies: { ltlAvailable: true, gtlAvailable: true },
		...overrides,
	};
}

function note(overrides = {}) {
	return {
		id: 'note',
		userId: 'author',
		user: { id: 'author', host: null, requireSigninToViewContents: false, makeNotesHiddenBefore: null },
		createdAt: '2026-11-06T23:59:00.000Z',
		text: 'text',
		cw: null,
		visibility: 'public',
		channelId: null,
		replyId: null,
		reply: null,
		renoteId: null,
		renote: null,
		poll: null,
		fileIds: [],
		files: [],
		reactions: {},
		...overrides,
	};
}

function connection(data) {
	const sent = [];
	const c = {
		user: data.user,
		userProfile: { mutedInstances: data.mutedInstances },
		following: data.following,
		followingChannels: new Set(data.followingChannels),
		mutingChannels: new Set(data.mutingChannels),
		userIdsWhoMeMuting: new Set(data.muting),
		userIdsWhoBlockingMe: new Set(data.blockingMe),
		userIdsWhoMeMutingRenotes: new Set(data.renoteMuting),
		subscriber: new EventEmitter(),
		sendMessageToWs: (type, body) => sent.push(copy({ type, body })),
	};
	const entity = new EntityOracle();
	entity.meta = { ugcVisibilityForVisitor: data.ugc };
	entity.cacheService = { userFollowingsCache: { fetch: async () => data.hidingFollowing ?? data.following } };
	entity.pack = async () => {
		throw new Error('PACK_NOT_CONFIGURED');
	};
	entity.populateMyReaction = async () => ':own:';
	return { c, sent, entity, hiding: new Hiding(entity.meta, entity) };
}

const classes = {
	userList: load('server/api/stream/channels/user-list.ts').UserListChannel,
	roleTimeline: load('server/api/stream/channels/role-timeline.ts').RoleTimelineChannel,
	antenna: load('server/api/stream/channels/antenna.ts').AntennaChannel,
};

async function observe(channel, id, changes = {}) {
	const input = { facts: facts(), params: { listId: 'target', roleId: 'target', antennaId: 'target' }, payload: note(), owns: true, available: true, availableOnEvent: true, members: ['author'], ...changes };
	const { c, sent, entity, hiding } = connection(input.facts);
	let packCalls = 0;
	const packArguments = [];
	entity.pack = async (noteId, viewer, options) => {
		packCalls++;
		packArguments.push({ id: noteId, viewerId: viewer?.id ?? null, detail: options.detail });
		if (input.missingNote) {
			throw new Error('MISSING_NOTE');
		}
		return copy(input.packed ?? input.payload);
	};
	let available = input.available;
	const ownerRepository = { exists: async () => input.owns };
	const roleRepository = { exists: async () => available };
	// The actual TypeORM projection omits withReplies even if the saved value is true.
	const membershipRepository = { find: async () => input.members.map(userId => ({ userId })) };
	const request = { id: 'channel-id', connection: c };
	const ch = channel === 'userList' ? new classes.userList(ownerRepository, membershipRepository, request, entity, hiding)
		: channel === 'roleTimeline' ? new classes.roleTimeline(request, roleRepository, entity, hiding)
		: new classes.antenna(request, ownerRepository, entity, hiding);
	let accepted = false;
	let error = null;
	try {
		accepted = await ch.init(input.params);
		await Promise.resolve();
		available = input.availableOnEvent;
		if (accepted) {
			if (channel === 'userList') {
				await ch.onNote(copy(input.payload));
			} else {
				await ch.onEvent({ type: input.eventType ?? 'note', body: copy(input.payload) });
			}
		}
	} catch (e) {
		error = e.message;
	}
	ch.dispose();
	observed.push({ id: `${channel}:${id}`, channel, input, accepted, sent, packCalls, packArguments, error });
}

for (const channel of Object.keys(classes)) {
	await observe(channel, 'ordinary');
	await observe(channel, 'invalid-id', { params: {} });
	await observe(channel, 'numeric-id', { params: { listId: 3, roleId: 3, antennaId: 3 } });
	if (channel !== 'roleTimeline') {
		await observe(channel, 'other-owner', { owns: false });
	}
	await observe(channel, 'mute', { facts: facts({ muting: ['author'] }) });
	await observe(channel, 'block', { facts: facts({ blockingMe: ['author'] }) });
	await observe(channel, 'instance-mute', { facts: facts({ mutedInstances: ['remote.example'] }), payload: note({ user: { id: 'author', host: 'remote.example' } }) });
	await observe(channel, 'followers', { payload: note({ visibility: 'followers' }) });
	await observe(channel, 'unfollowed', { facts: facts({ following: {} }), payload: note({ visibility: 'followers' }) });
	await observe(channel, 'specified', { payload: note({ visibility: 'specified', visibleUserIds: ['other'] }) });
	await observe(channel, 'specified-recipient', { payload: note({ visibility: 'specified', visibleUserIds: ['viewer'] }) });
	await observe(channel, 'historical-hide', { payload: note({ user: { id: 'author', makeNotesHiddenBefore: 0 } }) });
	for (const relation of ['reply', 'renote']) {
		const nested = note({ id: relation, userId: 'other', user: { id: 'other', host: null }, reactions: { like: 1 } });
		const outer = note({ [relation]: nested, [relation + 'Id']: relation, text: relation === 'renote' ? null : 'reply' });
		await observe(channel, relation, { payload: outer });
		await observe(channel, `${relation}-private`, { payload: { ...outer, [relation]: { ...nested, visibility: 'specified', visibleUserIds: ['other'] } } });
		await observe(channel, `${relation}-nested-muted`, { facts: facts({ muting: ['other'] }), payload: outer });
	}
	await observe(channel, 'renote-muted', { facts: facts({ renoteMuting: ['author'] }), payload: note({ text: null, renoteId: 'r', renote: note({ id: 'r' }) }) });
}
for (const [id, changes] of [
	['not-member', { members: [] }], ['channel-note', { payload: note({ channelId: 'channel' }) }],
	['files-only', { params: { listId: 'target', withFiles: true } }],
	['files-present', { params: { listId: 'target', withFiles: true }, payload: note({ fileIds: ['file'] }) }],
	['renotes-disabled', { params: { listId: 'target', withRenotes: false }, payload: note({ text: null, renoteId: 'r', renote: note({ id: 'r' }) }) }],
	['quote-enabled', { params: { listId: 'target', withRenotes: false }, payload: note({ text: 'quote', renoteId: 'r', renote: note({ id: 'r' }) }) }],
	['reply-to-me', { payload: note({ replyId: 'r', reply: note({ id: 'r', userId: 'viewer', user: { id: 'viewer', host: null } }) }) }],
	['self-reply', { payload: note({ replyId: 'r', reply: note({ id: 'r' }) }) }],
]) {
	await observe('userList', id, changes);
}
for (const [id, changes] of [
	['unavailable-init', { available: false }], ['unavailable-event', { availableOnEvent: false }],
	['guest', { facts: facts({ user: null }) }],
	['guest-signin', { facts: facts({ user: null }), payload: note({ user: { id: 'author', requireSigninToViewContents: true } }) }],
	['guest-ugc-none', { facts: facts({ user: null, ugc: 'none' }) }],
	['guest-ugc-local', { facts: facts({ user: null, ugc: 'local' }), payload: note({ user: { id: 'author', host: 'remote.example' } }) }],
	['other-event', { eventType: 'updated', payload: { id: 'event' } }],
]) {
	await observe('roleTimeline', id, changes);
}
await observe('antenna', 'guest', { facts: facts({ user: null }) });
await observe('antenna', 'repack', { payload: note({ text: 'raw' }), packed: note({ text: 'current' }) });
await observe('antenna', 'missing-note', { missingNote: true });
await observe('antenna', 'other-event', { eventType: 'updated', payload: { id: 'event' } });
const lifecycleContext = connection(facts());
let memberUsers = ['author'];
const lifecycleChannel = new classes.userList({ exists: async () => true }, { find: async () => memberUsers.map(userId => ({ userId })) }, { id: 'channel-id', connection: lifecycleContext.c }, lifecycleContext.entity, lifecycleContext.hiding);
await lifecycleChannel.init({ listId: 'target' });
await Promise.resolve();
const lifecycle = {
	intervalMs: [...timers.values()].map(timer => timer.milliseconds),
	initialMembers: Object.keys(lifecycleChannel.membershipsMap),
	listenersBefore: [lifecycleContext.c.subscriber.listenerCount('notesStream'), lifecycleContext.c.subscriber.listenerCount('userListStream:target')],
};
memberUsers = [];
await [...timers.values()][0].callback();
lifecycle.changedMembers = Object.keys(lifecycleChannel.membershipsMap);
const pendingReads = [];
lifecycleChannel.userListMembershipsRepository.find = () => new Promise(resolve => pendingReads.push(resolve));
const earlier = [...timers.values()][0].callback();
const later = [...timers.values()][0].callback();
pendingReads[1]([]);
await later;
lifecycle.completionOrderSnapshots = [Object.keys(lifecycleChannel.membershipsMap)];
pendingReads[0]([{ userId: 'author' }]);
await earlier;
lifecycle.completionOrderSnapshots.push(Object.keys(lifecycleChannel.membershipsMap));
lifecycleChannel.dispose();
lifecycle.listenersAfter = [lifecycleContext.c.subscriber.listenerCount('notesStream'), lifecycleContext.c.subscriber.listenerCount('userListStream:target')];
lifecycle.timersAfter = timers.size;
const output = { lifecycle, upstream: sha, blobs: Object.fromEntries([...blobs].map(([file, { blob }]) => [file, blob])), observations: observed };
writeFileSync(process.env.OUTPUT_FILE ?? new URL('source-cases.json', import.meta.url), JSON.stringify(output, null, 2) + '\n');
console.log(`Observed ${observed.length} pinned selection cases`);
