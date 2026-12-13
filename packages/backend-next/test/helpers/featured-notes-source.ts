/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { MiBlocking, MiMuting, MiNote, MiUser } from 'backend-upstream/entities';
import { Brackets } from 'typeorm';
import ts from 'typescript';
import { Hono } from 'hono';
import { compileInput, InputInvalid } from '../../src/modules/access/public.js';
import type { MiMeta } from 'backend-upstream/entities';
import type { Redis } from 'ioredis';
import type { EntityManager } from 'typeorm';

const directory = new URL('../fixtures/featured-notes/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.json', directory), 'utf8')) as {
	upstreamCommit: string;
	files: Record<string, { fixture: string; sha256: string }>;
};

class Endpoint {
	private readonly parse: ReturnType<typeof compileInput>;

	constructor(readonly meta: { allowGet: boolean; cacheSec: number }, schema: object,
		readonly execute: (params: unknown, me: { id: string } | null) => Promise<string[]>) {
		this.parse = compileInput(schema);
	}

	handle(input: unknown, viewer: { id: string } | null) {
		return this.execute(this.parse(input), viewer);
	}
}

function load<T>(name: string, bindings: Record<string, unknown> = {}): T {
	const fixture = manifest.files[name];
	const text = readFileSync(new URL(fixture.fixture, directory), 'utf8');
	if (manifest.upstreamCommit !== '8e07cf085adf7009583d234a208e30436f020e26' || createHash('sha256').update(text).digest('hex') !== fixture.sha256) {
		throw new Error(`Featured source drift: ${name}`);
	}
	const file = ts.createSourceFile(fixture.fixture, text, ts.ScriptTarget.Latest, true);
	const source = file.statements.filter(node => !ts.isImportDeclaration(node)).map(node => node.getText(file)).join('\n');
	const globals = { Brackets, Endpoint, DI: {}, Inject: () => () => {}, Injectable: () => () => {}, bindThis: () => {}, ...bindings };
	const exports = {};
	const javascript = ts.transpileModule(source, { compilerOptions: {
		module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true,
	} }).outputText;
	new Function('exports', ...Object.keys(globals), javascript)(exports, ...Object.values(globals));
	return exports as T;
}

type Constructor<T = unknown> = new (...args: unknown[]) => T;
const { FeaturedService } = load<{ FeaturedService: new (redis: Redis) => {
	getGlobalNotesRanking(threshold: number): Promise<string[]>;
	getInChannelNotesRanking(channelId: string, threshold: number): Promise<string[]>;
	getPerUserNotesRanking(userId: string, threshold: number): Promise<string[]>;
} }>('FeaturedService');
const { QueryService } = load<{ QueryService: Constructor }>('QueryService');
const { default: Featured } = load<{ default: Constructor<Endpoint> }>('featured', load('is-user-related'));

export function createFeaturedSourceRanking(redis: Redis) {
	return new FeaturedService(redis);
}

export function createFeaturedSourceApp(manager: EntityManager, redis: Redis, meta: MiMeta) {
	const notes = manager.getRepository(MiNote);
	const users = manager.getRepository(MiUser);
	const mutings = manager.getRepository(MiMuting);
	const blockings = manager.getRepository(MiBlocking);
	const query = new QueryService(null, null, null, null, null, null, null, meta, null);
	const cache = {
		userMutingsCache: { fetch: async (id: string) => new Set((await mutings.findBy({ muterId: id })).map(row => row.muteeId)) },
		userBlockedCache: { fetch: async (id: string) => new Set((await blockings.findBy({ blockeeId: id })).map(row => row.blockerId)) },
	};
	const pack = { packMany: (rows: MiNote[]) => rows.map(row => row.id) };
	const featured = new Featured(notes, cache, pack, createFeaturedSourceRanking(redis), query);

	const app = new Hono();
	app.on(featured.meta.allowGet ? ['GET', 'POST'] : ['POST'], '/api/notes/featured', async context => {
		const get = context.req.method === 'GET';
		const input = get ? context.req.query() : await context.req.json();
		const authorization = context.req.header('Authorization');
		const token = authorization?.startsWith('Bearer ') ? authorization.slice('Bearer '.length) : input?.i;
		context.header('Cache-Control', 'private, max-age=0, must-revalidate');
		if (token != null && typeof token !== 'string') {
			return context.body(null, 400);
		}
		const viewer = token == null ? null : await users.findOneBy({ token });
		if (token != null && viewer === null) {
			return context.json({ error: { code: 'AUTHENTICATION_FAILED' } }, 401);
		}
		try {
			if (get && typeof input.limit === 'string') {
				try {
					input.limit = JSON.parse(input.limit);
				} catch {
					return context.json({ error: { code: 'INVALID_PARAM' } }, 400);
				}
			}
			const rows = await featured.handle(input, viewer);
			if (get && featured.meta.cacheSec && !token && !viewer) {
				context.header('Cache-Control', `public, max-age=${featured.meta.cacheSec}`);
			}
			return context.json(rows);
		} catch (error) {
			if (error instanceof InputInvalid) {
				return context.json({ error: { code: 'INVALID_PARAM' } }, 400);
			}
			return context.json({ error: { code: 'INTERNAL_ERROR' } }, 500);
		}
	});
	return app;
}
