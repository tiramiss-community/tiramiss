/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { readFileSync } from 'node:fs';
import { Brackets, In } from 'typeorm';
import { MiBlocking, MiClip, MiClipFavorite, MiClipNote, MiFollowing, MiMuting, MiNote, MiUserProfile } from 'backend-upstream/entities';
import ts from 'typescript';
import { compileInput } from '../../src/modules/access/public.js';
import manifest from '../fixtures/clip-read/manifest.json' with { type: 'json' };
import type { EntityManager } from 'typeorm';
import type { MiMeta } from 'backend-upstream/entities';

export type ClipReadEndpoint = 'clips/list' | 'clips/my-favorites' | 'clips/notes' | 'notes/clips' | 'users/clips';
type Viewer = { id: string } | null;

class Endpoint {
	private readonly parse: (input: unknown) => unknown;

	constructor(readonly meta: { requireCredential?: boolean; kind?: string }, schema: object, private readonly execute: (input: unknown, me: Viewer) => Promise<unknown>) {
		this.parse = compileInput(schema);
	}

	handle(input: unknown, viewerId: string | null) {
		return this.execute(this.parse(input), viewerId ? { id: viewerId } : null);
	}
}

class ApiError extends Error {
	constructor(body: { message: string }) {
		super(body.message);
		Object.assign(this, body);
	}
}

class IdentifiableError extends Error {
	constructor(readonly id: string, message: string) {
		super(message);
	}
}

function load<T>(name: keyof typeof manifest.files, globals: Record<string, unknown> = {}, members?: readonly string[]): T {
	const source = readFileSync(new URL(`../fixtures/clip-read/${manifest.files[name].fixture}`, import.meta.url), 'utf8');
	const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);
	let text;
	if (members) {
		const declaration = file.statements.find(ts.isClassDeclaration)!;
		const selected = members.map(key => declaration.members.find(node => node.name?.getText(file) === key)!.getText(file));
		text = `export class ${name} { ${selected.join('\n')} }`;
	} else {
		text = file.statements.filter(node => !ts.isImportDeclaration(node)).map(node => node.getText(file)).join('\n');
	}

	const js = ts.transpileModule(text, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true } }).outputText;
	const bindings = { Endpoint, ApiError, IdentifiableError, Brackets, In, DI: {}, bindThis: () => {}, Injectable: () => () => {}, Inject: () => () => {}, ...globals };
	const exports = {};
	new Function('exports', ...Object.keys(bindings), js)(exports, ...Object.values(bindings));
	return exports as T;
}

type Constructor<T = object> = new (...args: unknown[]) => T;
const { QueryService } = load<{ QueryService: Constructor }>('QueryService');
const { GetterService } = load<{ GetterService: Constructor }>('GetterService', {}, ['getNote']);
const { sqlLikeEscape } = load<{ sqlLikeEscape: (s: string) => string }>('sqlLikeEscape');
const { ClipEntityService } = load<{ ClipEntityService: Constructor }>('ClipEntityService', {
	awaitAll: async (values: Record<string, unknown>) => Object.fromEntries(await Promise.all(Object.entries(values).map(async ([key, value]) => [key, await value]))),
});

export function createClipReadSource(manager: EntityManager, meta: MiMeta, id: { newId(date: number): string; createdAtFromId(id: string): number }) {
	const { default: List } = load<{ default: Constructor<Endpoint> }>('clips/list');
	const { default: Favorites } = load<{ default: Constructor<Endpoint> }>('clips/my-favorites');
	const { default: Notes } = load<{ default: Constructor<Endpoint> }>('clips/notes', { sqlLikeEscape });
	const { default: ByNote } = load<{ default: Constructor<Endpoint> }>('notes/clips');
	const { default: ByUser } = load<{ default: Constructor<Endpoint> }>('users/clips');
	const clips = manager.getRepository(MiClip);
	const notes = manager.getRepository(MiNote);
	const memberships = manager.getRepository(MiClipNote);
	const favorites = manager.getRepository(MiClipFavorite);
	const query = new QueryService(manager.getRepository(MiUserProfile), manager.getRepository(MiFollowing), null,
		manager.getRepository(MiBlocking), null, manager.getRepository(MiMuting), null, meta, { gen: id.newId });
	const clipPacker = new ClipEntityService(clips, memberships, favorites, {
		pack: (userId: string) => ({ id: userId }),
		packMany: async (ids: string[]) => ids.map(id => ({ id })),
	}, { parse: (value: string) => ({ date: new Date(id.createdAtFromId(value)) }) });
	const notePacker = { packMany: (rows: MiNote[]) => rows.map(row => row.id) };
	const getter = Object.assign(new GetterService(), { notesRepository: notes });
	return {
		'clips/list': new List(clips, query, clipPacker),
		'clips/my-favorites': new Favorites(favorites, clipPacker),
		'clips/notes': new Notes(clips, notes, memberships, notePacker, query),
		'notes/clips': new ByNote(clips, memberships, clipPacker, getter),
		'users/clips': new ByUser(clips, clipPacker, query),
	} satisfies Record<ClipReadEndpoint, Endpoint>;
}
