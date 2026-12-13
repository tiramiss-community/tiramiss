/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { Brackets, EntityNotFoundError, In } from 'typeorm';
import ts from 'typescript';
import { MiBlocking, MiChannel, MiDriveFile, MiFollowing, MiMuting, MiNote, MiNoteReaction, MiPoll, MiPollVote, MiRenoteMuting, MiUser, MiUserProfile } from 'backend-upstream/entities';
import { compileInput, InputInvalid } from '../../src/modules/access/public.js';
import type { Redis } from 'ioredis';
import type { EntityManager } from 'typeorm';
import type { MiMeta } from 'backend-upstream/entities';
import type { createIdCodec } from '../../src/platform/id-codec.js';

const kinds = ['children', 'conversation', 'replies', 'renotes'] as const;
type Constructor<T = unknown> = new (...args: unknown[]) => T;
type PinnedError = Error & { message: string; code: string; id: string; kind: string; httpStatusCode?: number };

export class PinnedNotesEndpoint {
	private readonly parse: ReturnType<typeof compileInput>;

	constructor(_meta: unknown, schema: object, readonly execute: (params: unknown, me: { id: string } | null) => Promise<unknown>) {
		this.parse = compileInput(schema);
	}

	handle(input: unknown, viewer: { id: string } | null) {
		return this.execute(this.parse(input), viewer);
	}
}

export function loadPinnedNoteSource<T>(directory: string, name: string, bindings: Record<string, unknown> = {}): T {
	const location = new URL(`../fixtures/${directory}/`, import.meta.url);
	const manifest = JSON.parse(readFileSync(new URL('manifest.json', location), 'utf8')) as {
		upstreamCommit: string;
		files: Record<string, { fixture: string; sha256: string }>;
	};
	const fixture = manifest.files[name];
	const text = readFileSync(new URL(fixture.fixture, location), 'utf8');
	if (manifest.upstreamCommit !== '8e07cf085adf7009583d234a208e30436f020e26' || createHash('sha256').update(text).digest('hex') !== fixture.sha256) {
		throw new Error(`Related-note source drift: ${name}`);
	}

	const file = ts.createSourceFile(fixture.fixture, text, ts.ScriptTarget.Latest, true);
	const source = file.statements.filter(node => !ts.isImportDeclaration(node)).map(node => node.getText(file)).join('\n');
	const globals = {
		Brackets, Endpoint: PinnedNotesEndpoint, EntityNotFoundError, In, DI: {},
		Inject: () => () => {}, Injectable: () => () => {},
		bindThis: (_target: object, _key: string, descriptor: PropertyDescriptor) => ({
			configurable: true,
			get(this: object) {
				return descriptor.value.bind(this);
			},
		}),
		DebounceLoader: class {
			constructor(readonly load: (id: string) => Promise<MiNote>) {}
		},
		...bindings,
	};
	const exports = {};
	const javascript = ts.transpileModule(source, { compilerOptions: {
		module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true,
	} }).outputText;
	new Function('exports', ...Object.keys(globals), javascript)(exports, ...Object.values(globals));
	return exports as T;
}

const local = <T>(name: string, bindings?: Record<string, unknown>) => loadPinnedNoteSource<T>('related-notes', name, bindings);
export const { ApiError } = local<{ ApiError: Constructor<PinnedError> }>('error');
const { QueryService } = loadPinnedNoteSource<{ QueryService: Constructor }>('public-timelines', 'QueryService');
const { GetterService } = local<{ GetterService: Constructor }>('GetterService', local('identifiable-error'));
const { NoteEntityService } = local<{ NoteEntityService: Constructor<{ onModuleInit(): void }> }>('NoteEntityService', {
	...local<object>('await-all'),
	...local<object>('should-hide-note-by-time'),
});

const { ReactionsBufferingService } = local<{ ReactionsBufferingService: Constructor }>('ReactionsBufferingService');

const constructors = Object.fromEntries(kinds.map(kind => [kind, local<{ default: Constructor<PinnedNotesEndpoint> }>(kind, { ApiError }).default]));

export function createPinnedNoteServices(manager: EntityManager, ids: ReturnType<typeof createIdCodec>, meta: MiMeta, reactionsRedis: Redis) {
	const idService = { gen: ids.newId, parse: (id: string) => ({ date: new Date(ids.createdAtFromId(id)) }) };
	const notes = manager.getRepository(MiNote);
	const users = manager.getRepository(MiUser);
	const followings = manager.getRepository(MiFollowing);
	const query = new QueryService(manager.getRepository(MiUserProfile), followings, null,
		manager.getRepository(MiBlocking), null, manager.getRepository(MiMuting), manager.getRepository(MiRenoteMuting), meta, idService);
	const getter = new GetterService(users, notes, null);

	const packUser = async (src: string | MiUser) => {
		const user = typeof src === 'string' ? await users.findOneByOrFail({ id: src }) : src;
		return {
			id: user.id, name: user.name, username: user.username, host: user.host, requireSigninToViewContents: user.requireSigninToViewContents,
			makeNotesFollowersOnlyBefore: user.makeNotesFollowersOnlyBefore, makeNotesHiddenBefore: user.makeNotesHiddenBefore,
		};
	};
	const services = {
		IdService: idService,
		UserEntityService: { pack: packUser, packMany: (src: (string | MiUser)[]) => Promise.all(src.map(packUser)) },
		DriveFileEntityService: {
			async packManyByIdsMap(fileIds: string[]) {
				return new Map((await manager.getRepository(MiDriveFile).findBy({ id: In(fileIds) })).map(file => [file.id, { id: file.id }]));
			},
		},
		CustomEmojiService: {
			populateEmojis: () => ({}),
			prefetchEmojis() {},
			parseEmojiStr: () => ({ name: null, host: null }),
		},
		ReactionService: { decodeReaction: () => ({ name: null }), convertLegacyReactions: (r: unknown) => r, convertLegacyReaction: (r: unknown) => r },
		ReactionsBufferingService: new ReactionsBufferingService(null, { on() {} }, reactionsRedis, notes),
		CacheService: { userFollowingsCache: { fetch: async (followerId: string) => Object.fromEntries(
			(await followings.findBy({ followerId })).map(row => [row.followeeId, true]),
		) } },
	};
	const packer = new NoteEntityService({ get: (key: keyof typeof services) => services[key] },
		meta, users, notes, followings, manager.getRepository(MiPoll), manager.getRepository(MiPollVote),
		manager.getRepository(MiNoteReaction), manager.getRepository(MiChannel));
	packer.onModuleInit();
	return { notes, users, query, getter, packer, idService };
}

export function createRelatedNotesSource(manager: EntityManager, ids: ReturnType<typeof createIdCodec>, meta: MiMeta, reactionsRedis: Redis) {
	const { notes, users, query, getter, packer } = createPinnedNoteServices(manager, ids, meta, reactionsRedis);
	const endpoints = {
		children: new constructors.children(notes, packer, query),
		conversation: new constructors.conversation(notes, meta, packer, getter),
		replies: new constructors.replies(notes, packer, query),
		renotes: new constructors.renotes(notes, packer, query, getter),
	};

	const app = new Hono();
	for (const kind of kinds) {
		app.post(`/api/notes/${kind}`, async c => {
			const input = await c.req.json();
			const token = c.req.header('Authorization')?.slice('Bearer '.length) ?? input.i;
			const viewer = token?.length ? await users.findOneBy({ token }) : null;
			if (token?.length && !viewer) {
				return c.json({ error: { code: 'AUTHENTICATION_FAILED' } }, 401);
			}

			try {
				return c.json(await endpoints[kind].handle(input, viewer));
			} catch (error) {
				if (error instanceof ApiError) {
					const { message, code, id, kind, info } = error as PinnedError & { info?: unknown };
					return c.json({ error: { message, code, id, kind, info } }, 400);
				}
				if (error instanceof InputInvalid) {
					return c.json({ error: { code: 'INVALID_PARAM' } }, 400);
				}

				return c.json({ error: { code: 'INTERNAL_ERROR' } }, 500);
			}
		});
	}
	return app;
}
