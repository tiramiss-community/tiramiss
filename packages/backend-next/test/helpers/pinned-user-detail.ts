/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import type { MiNote } from 'backend-upstream/entities';
import { In } from 'typeorm';

// Same complete, byte-verified UserEntityService source used by the feed comparator.
const source = readFileSync(new URL('../fixtures/user-feeds/user.ts.txt', import.meta.url), 'utf8');
const sha = 'c986907bacb822863fe19214b7ec1443c02ebb028820f33932e7cde7f47f6464';
const ast = ts.createSourceFile('UserEntityService.ts', source, ts.ScriptTarget.Latest, true);
const owner = ast.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'UserEntityService') as ts.ClassDeclaration;
const methods = ['getRelation', 'getRelations', 'getIdenticonUrl', 'getOnlineStatus', 'pack', 'packMany'];
const code = methods.map(name => owner.members.find(member => member.name?.getText(ast) === name)!.getText(ast).replaceAll('@bindThis', '')).join('\n');

export function createPinnedUserDetail(bindings: Record<string, unknown>) {
	if (createHash('sha256').update(source).digest('hex') !== sha) {
		throw Error('Fixed UserEntityService source changed');
	}
	const js = ts.transpileModule(`class UserEntityService { ${code} }`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
	const helpers = {
		In,
		toArray: <T>(v: T | T[]) => Array.isArray(v) ? v : [v],
		awaitAll: async (v: Record<string, unknown>) => Object.fromEntries(await Promise.all(Object.entries(v).map(async ([k, value]) => [k, await value]))),
		USER_ONLINE_THRESHOLD: 1000 * 60 * 10,
		USER_ACTIVE_THRESHOLD: 1000 * 60 * 60 * 24 * 3,
	};
	const instance = new Function(...Object.keys(helpers), `${js}\nreturn new UserEntityService();`)(...Object.values(helpers));
	return Object.assign(instance, bindings) as {
		pack(id: string, viewer: { id: string } | null, options: { schema: string }): Promise<Record<string, unknown>>;
		packMany(ids: string[], viewer: { id: string } | null, options: { schema: string }): Promise<Record<string, unknown>[]>;
	};
}

const noteSource = readFileSync(new URL('../fixtures/user-detail/NoteEntityService.packMany.ts.txt', import.meta.url), 'utf8');

export function createPinnedNoteHints(bindings: Record<string, unknown>, now: number) {
	if (createHash('sha256').update(noteSource).digest('hex') !== '7daadfdde54bb7e2e777a705a72746ab9d47f8a5df05b94a3c311b6eb0570bc6') {
		throw Error('Fixed NoteEntityService pin methods changed');
	}
	const classStart = noteSource.indexOf('\tpublic async populateMyReaction');
	const code = noteSource.slice(0, classStart) + 'class NoteEntityService {\n' + noteSource.slice(classStart) + '}';
	const js = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
	const instance = new Function('In', 'Date', `${js}\nreturn new NoteEntityService();`)(In, { now: () => now });
	return Object.assign(instance, bindings) as {
		packMany(notes: MiNote[], viewer: { id: string }, options: { detail: boolean }): Promise<unknown[]>;
	};
}
