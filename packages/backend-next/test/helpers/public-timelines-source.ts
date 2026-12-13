/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { Brackets } from 'typeorm';
import { MiBlocking, MiChannel, MiChannelMuting, MiFollowing, MiMuting, MiNote, MiRenoteMuting, MiUserProfile } from 'backend-upstream/entities';
import { compileInput } from '../../src/modules/access/public.js';
import type { MiMeta } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';
import type { Redis } from 'ioredis';

const directory = new URL('../fixtures/public-timelines/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.json', directory), 'utf8')) as {
	upstreamCommit: string;
	files: Record<string, { fixture: string; sha256: string }>;
};

function source(name: string) {
	const fixture = manifest.files[name];
	const text = readFileSync(new URL(fixture.fixture, directory), 'utf8');
	if (manifest.upstreamCommit !== '8e07cf085adf7009583d234a208e30436f020e26' || createHash('sha256').update(text).digest('hex') !== fixture.sha256) {
		throw new Error(`Public timeline source drift: ${name}`);
	}
	return ts.createSourceFile(fixture.fixture, text, ts.ScriptTarget.Latest, true);
}

class Endpoint {
	constructor(_meta: unknown, schema: object, readonly execute: (params: unknown, me: { id: string } | null) => Promise<string[]>) {
		this.parse = compileInput(schema);
	}

	private parse: ReturnType<typeof compileInput>;

	handle(input: unknown, me: string | null) {
		return this.execute(this.parse(input), me ? { id: me } : null);
	}
}

class ApiError extends Error {
	constructor(body: { message: string }) {
		super(body.message);
		Object.assign(this, body);
	}
}

function evaluate(text: string, bindings: Record<string, unknown> = {}) {
	const out = {};
	const globals = { Brackets, Endpoint, ApiError, DI: {}, bindThis: () => {}, Inject: () => () => {}, Injectable: () => () => {}, ...bindings };
	const javascript = ts.transpileModule(text, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true } }).outputText;
	new Function('exports', ...Object.keys(globals), javascript)(out, ...Object.values(globals));
	return out;
}

function load(name: string, bindings?: Record<string, unknown>) {
	const file = source(name);
	return evaluate(file.statements.filter(node => !ts.isImportDeclaration(node)).map(node => node.getText(file)).join('\n'), bindings);
}

function loadUtility() {
	const file = source('UtilityService');
	const utility = file.statements.find(ts.isClassDeclaration);
	const blockedHost = utility?.members.find(node => node.name?.getText(file) === 'isBlockedHost');
	if (!blockedHost) {
		throw new Error('Pinned isBlockedHost missing');
	}
	const loaded = evaluate(`export class Utility { ${blockedHost.getText(file)} }`) as { Utility: new () => unknown };
	return new loaded.Utility();
}

type Constructor<T = unknown> = new (...args: unknown[]) => T;
const { QueryService } = load('QueryService') as { QueryService: Constructor };
const { FanoutTimelineService } = load('FanoutTimelineService') as { FanoutTimelineService: Constructor };
const { FanoutTimelineEndpointService } = load('FanoutTimelineEndpointService', {
	...load('is-user-related'), ...load('is-instance-muted'), ...load('is-channel-related'), ...load('is-renote'),
	isReply: () => {
		throw new Error('LTL must not request excludeReplies');
	},
}) as { FanoutTimelineEndpointService: Constructor };
const { default: Local } = load('local-timeline') as { default: Constructor<Endpoint> };
const { default: Global } = load('global-timeline') as { default: Constructor<Endpoint> };
const utility = loadUtility();
const { ChannelMutingService } = load('ChannelMutingService', {
	RedisKVCache: class {
		readonly fetch: (id: string) => Promise<Set<string>>;

		constructor(_redis: unknown, _key: string, options: { fetcher: (id: string) => Promise<Set<string>> }) {
			this.fetch = options.fetcher;
		}
	},
}) as { ChannelMutingService: Constructor };

export function createPublicTimelineSource(manager: EntityManager, redis: Redis, idFromDate: (date: number) => string, meta: MiMeta) {
	const id = { gen: idFromDate };
	const notes = manager.getRepository(MiNote);
	const profile = manager.getRepository(MiUserProfile);
	const followings = manager.getRepository(MiFollowing);
	const blockings = manager.getRepository(MiBlocking);
	const mutings = manager.getRepository(MiMuting);
	const renoteMutings = manager.getRepository(MiRenoteMuting);
	const query = new QueryService(profile, followings, null, blockings, null, mutings, renoteMutings, meta, id);
	const lists = new FanoutTimelineService(redis, id);

	const pack = { packMany: (rows: MiNote[]) => rows.map(row => row.id) };
	const role = { getUserPolicies: () => ({ ltlAvailable: true, gtlAvailable: true, ...meta.policies }) };
	const chart = { read() {} };
	const channel = new ChannelMutingService(
		null, { on() {} }, manager.getRepository(MiChannel), manager.getRepository(MiChannelMuting), id, null,
	);
	const fanout = new FanoutTimelineEndpointService(notes, meta, pack, {
		userMutingsCache: { fetch: async (id: string) => new Set((await mutings.findBy({ muterId: id })).map(row => row.muteeId)) },
		renoteMutingsCache: { fetch: async (id: string) => new Set((await renoteMutings.findBy({ muterId: id })).map(row => row.muteeId)) },
		userBlockedCache: { fetch: async (id: string) => new Set((await blockings.findBy({ blockeeId: id })).map(row => row.blockerId)) },
		userProfileCache: { fetch: (userId: string) => profile.findOneByOrFail({ userId }) },
	}, lists, utility, channel);

	return { local: new Local(meta, notes, pack, role, chart, id, fanout, query, channel), global: new Global(notes, pack, query, role, chart) };
}
