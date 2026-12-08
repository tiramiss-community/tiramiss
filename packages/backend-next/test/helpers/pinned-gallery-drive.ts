/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { In } from 'typeorm';
import ts from 'typescript';
import manifest from '../fixtures/gallery/manifest.json' with { type: 'json' };
const path = 'packages/backend/src/core/entities/DriveFileEntityService.ts';
const bytes = readFileSync(new URL('../fixtures/gallery/DriveFileEntityService.ts.txt', import.meta.url));
assert.equal(createHash('sha256').update(bytes).digest('hex'), manifest.files[path]);
const file = ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
const methods = Object.fromEntries(['packManyByIds', 'packManyByIdsMap', 'packMany', 'packNullable', 'getPublicProperties', 'getPublicUrl', 'getThumbnailUrl'].map(name => {
	const method = file.statements.find(ts.isClassDeclaration)!.members.find(node => node.name?.getText(file) === name) as ts.MethodDeclaration;
	const async = method.modifiers?.some(node => node.kind === ts.SyntaxKind.AsyncKeyword) ? 'async ' : '';
	const fn = vm.runInNewContext(ts.transpile(`(${async}function(${method.parameters.map(parameter => parameter.getText(file)).join(',')}) ${method.body!.getText(file)})`, { target: ts.ScriptTarget.ES2022 }), {
		In, deepClone: structuredClone, isMimeImage: (type: string) => type === 'image/png',
		awaitAll: async (values: Record<string, unknown>) => Object.fromEntries(await Promise.all(Object.entries(values).map(async ([key, value]) => [key, await value]))),
	});
	return [name, fn];
}));
/** Literal fixed-source chain, local PNG fixture only; repository, clock and mime classification are doubles. */
export function packPinnedGalleryFiles(ids: string[], files: readonly object[], createdAtFromId: (id: string) => number) {
	const context = { ...methods, driveFilesRepository: { findBy: async () => files }, config: { url: 'http://example.test', externalMediaProxyEnabled: false }, meta: { proxyRemoteFiles: false }, idService: { parse: (id: string) => ({ date: new Date(createdAtFromId(id)) }) } };
	return methods.packManyByIds.call(context, ids) as Promise<Record<string, unknown>[]>;
}
