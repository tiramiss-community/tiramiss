/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Ajv } from 'ajv';
import ts from 'typescript';
import { Brackets, In } from 'typeorm';
import { MiChannel, MiChannelFavorite, MiChannelFollowing, MiChannelMuting, MiDriveFile, MiNote } from 'backend-upstream/entities';
import { pinnedChannelPagination } from './channel-follow-source.js';
import { compileChannelMuteSource } from './channel-mute-source.js';
import type { EntityManager } from 'typeorm';

const hashes = {
	search: 'ee3d6a7bb937cb2d7dfd387fc39fa2635fcb3fbd96105b8e881c7109279e406a',
	owned: '9d5ca4db3ec795f2bae23045a9d9f4c3ae8c76b4583050c3287d468339cff90a',
	'my-favorites': '96d8219a3b9c4a9863a0dae867e015d0c96ad59a2bcc8385d7636cc84ee44265',
	featured: 'b3dc6768029d5095559e31d1429b3e90ac93769ab01b8fe9d9fe527a06ab517b',
	ChannelEntityService: '55db060aa177e4dff9faf6c5c97726a5169d72cf117bf2171e12cce24bbadab7',
	'sql-like-escape': '9ef798e1cc6574bdce2105685d0f38b6ac9e40e800e2a78a2f1611b37f0f9253',
};

export type CatalogEndpoint = 'search' | 'owned' | 'my-favorites' | 'featured';

function pinnedSource(name: keyof typeof hashes) {
	const text = readFileSync(new URL('../fixtures/channel-catalog/' + name + '.ts.txt', import.meta.url), 'utf8');
	if (createHash('sha256').update(text).digest('hex') !== hashes[name]) {
		throw new Error('Pinned channel catalog source drift: ' + name);
	}
	return ts.createSourceFile(name + '.ts', text, ts.ScriptTarget.Latest, true);
}

const ajv = new Ajv({ useDefaults: true });
ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);

export function pinnedCatalogEndpoint(
	operation: CatalogEndpoint,
	manager: EntityManager,
	ids: { newId(date: number): string; createdAtFromId(id: string): number },
) {
	const file = pinnedSource(operation);
	const endpoint = file.statements.find(ts.isClassDeclaration)!;
	const ctor = endpoint.members.find(ts.isConstructorDeclaration)!;
	const superCall = (ctor.body!.statements[0] as ts.ExpressionStatement).expression as ts.CallExpression;
	const declarations = file.statements.filter(ts.isVariableStatement).flatMap(node => node.declarationList.declarations);
	const meta = declarations.find(node => node.name.getText() === 'meta')!.initializer!;
	const params = declarations.find(node => node.name.getText() === 'paramDef')!.initializer!;

	const packer = pinnedSource('ChannelEntityService').statements.find(ts.isClassDeclaration)!;
	const pack = packer.members.find(node => node.name?.getText() === 'pack') as ts.MethodDeclaration;
	const sqlLikeEscape = pinnedSource('sql-like-escape').statements.find(ts.isFunctionDeclaration)!;
	const channelsRepository = manager.getRepository(MiChannel);
	const packReceiver = {
		channelsRepository,
		channelFollowingsRepository: manager.getRepository(MiChannelFollowing),
		channelFavoritesRepository: manager.getRepository(MiChannelFavorite),
		channelMutingRepository: manager.getRepository(MiChannelMuting),
		notesRepository: manager.getRepository(MiNote),
		driveFilesRepository: manager.getRepository(MiDriveFile),
		driveFileEntityService: { getPublicUrl: (file: MiDriveFile) => file.url },
		idService: { parse: (id: string) => ({ date: new Date(ids.createdAtFromId(id)) }) },
	};
	const channelEntityService = {
		pack: compileChannelMuteSource(
			'async function(' + pack.parameters.map(node => node.getText()).join(',') + ') ' + pack.body!.getText(),
			{ In },
		).bind(packReceiver),
	};

	return {
		meta: compileChannelMuteSource(meta.getText()) as { requireCredential: boolean; kind?: string; allowGet?: boolean },
		validate: ajv.compile(compileChannelMuteSource(params.getText())),
		execute: compileChannelMuteSource(
			superCall.arguments[2].getText(),
			{ Brackets, sqlLikeEscape: compileChannelMuteSource(sqlLikeEscape.getText().replace(/^export /, '')) },
			{
				channelsRepository,
				channelFavoritesRepository: manager.getRepository(MiChannelFavorite),
				channelEntityService,
				queryService: { makePaginationQuery: pinnedChannelPagination(ids.newId) },
			},
		) as (input: object, actor: { id: string } | null) => Promise<{ id: string }[]>,
	};
}
