/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Ajv } from 'ajv';
import { MiMuting, MiRenoteMuting } from 'backend-upstream/entities';
import ts from 'typescript';
import { compileChannelMuteSource } from './channel-mute-source.js';
import { pinnedChannelPagination } from './channel-follow-source.js';
import type { EntityManager } from 'typeorm';

const hashes = {
	mute: 'ae3a8f9a0bdd0ed9dcfb1cc9296b0e29843a044b3a2aba0402ea2b64f573c0dd',
	'renote-mute': '99fdaf7e1e936f6fc771c1613a59c16ef1651a58f7f838196fb5aa69f570166e',
	MutingEntityService: '7d4b894c0a67afda6062fb5471ed8a70336d674b8736a408e3344c5d7a7dadaa',
	RenoteMutingEntityService: 'cd5df7677cee70d9621fb4a6b028caa84b4744ccf8c530853d0f3346f3ef4271',
};

function source(name: keyof typeof hashes) {
	const text = readFileSync(new URL(`../fixtures/user-mute-list/${name}.ts.txt`, import.meta.url), 'utf8');
	if (createHash('sha256').update(text).digest('hex') !== hashes[name]) {
		throw new Error(`Fixed mute-list source changed: ${name}`);
	}
	return ts.createSourceFile(`${name}.ts`, text, ts.ScriptTarget.Latest, true);
}

type Actor = { id: string };
type SourceRow = MiMuting | MiRenoteMuting;
type SourcePacker = {
	pack(row: SourceRow | string, viewer?: Actor | null, hints?: { packedMutee: Record<string, unknown> }): Promise<Record<string, unknown>>;
	packMany(rows: SourceRow[], viewer: Actor): Promise<Record<string, unknown>[]>;
};

export function createPinnedMuteList(
	kind: 'mute' | 'renote-mute',
	manager: EntityManager,
	users: object,
	ids: { createdAtFromId(id: string): number; newId(date: number): string },
) {
	const mute = kind === 'mute';
	const repository = manager.getRepository<SourceRow>(mute ? MiMuting : MiRenoteMuting);
	const owner = source(mute ? 'MutingEntityService' : 'RenoteMutingEntityService').statements.find(ts.isClassDeclaration)!;
	const packer: Record<string, unknown> = {
		[mute ? 'mutingsRepository' : 'renoteMutingsRepository']: repository,
		idService: { parse: (id: string) => ({ date: new Date(ids.createdAtFromId(id)) }) },
		userEntityService: users,
	};
	const awaitAll = async (values: Record<string, unknown>) =>
		Object.fromEntries(await Promise.all(Object.entries(values).map(async ([key, value]) => [key, await value])));
	for (const name of ['pack', 'packMany']) {
		const method = owner.members.find(node => node.name?.getText() === name) as ts.MethodDeclaration;
		packer[name] = compileChannelMuteSource(
			`async function(${method.parameters.map(parameter => parameter.getText()).join(',')}) ${method.body!.getText()}`,
			{ awaitAll },
		).bind(packer);
	}

	const endpoint = source(kind);
	const variables = endpoint.statements.filter(ts.isVariableStatement).flatMap(node => node.declarationList.declarations);
	const evaluate = (name: string) => compileChannelMuteSource(variables.find(node => node.name.getText() === name)!.initializer!.getText());
	const ajv = new Ajv({ useDefaults: true });
	ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);
	const validate = ajv.compile(evaluate('paramDef'));

	const declaration = endpoint.statements.find(ts.isClassDeclaration)!;
	const constructor = declaration.members.find(ts.isConstructorDeclaration)!;
	const call = constructor.body!.statements[0] as ts.ExpressionStatement & { expression: ts.CallExpression };
	const list = compileChannelMuteSource(call.expression.arguments[2].getText(), {}, {
		[mute ? 'mutingsRepository' : 'renoteMutingsRepository']: repository,
		[mute ? 'mutingEntityService' : 'renoteMutingEntityService']: packer,
		queryService: { makePaginationQuery: pinnedChannelPagination(ids.newId) },
	}) as (input: object, viewer: Actor) => Promise<Record<string, unknown>[]>;
	return {
		list(input: object, viewer: Actor) {
			if (!validate(input)) {
				throw new Error(`Invalid source input: ${JSON.stringify(validate.errors)}`);
			}
			return list(input, viewer);
		},
		validate,
		meta: evaluate('meta'),
		packer: packer as SourcePacker,
	};
}
