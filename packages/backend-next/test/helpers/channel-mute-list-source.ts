/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { Brackets, In } from 'typeorm';
import { MiChannel, MiChannelFavorite, MiChannelFollowing, MiChannelMuting, MiDriveFile, MiNote } from 'backend-upstream/entities';
import { channelMuteSource, compileChannelMuteSource } from './channel-mute-source.js';
import type { EntityManager } from 'typeorm';

const hashes = {
	list: 'cfe8c63d95c94c5aa9a69cb9667c6224a99ae3325a36e06b859215bd0eafb008',
	ChannelEntityService: 'ca5caeb2c097e452bde13db460cfcdc32cd35e340a72e0978cbf6a78b0a39e81',
};

function source(name: keyof typeof hashes) {
	const text = readFileSync(new URL(`../fixtures/channel-mute/${name}.ts.txt`, import.meta.url), 'utf8');
	if (createHash('sha256').update(text).digest('hex') !== hashes[name]) {
		throw new Error(`Pinned channel mute list source drift: ${name}`);
	}
	return ts.createSourceFile(`${name}.ts`, text, ts.ScriptTarget.Latest, true);
}

export function createPinnedMutedChannelList(manager: EntityManager, now: number, createdAtFromId: (id: string) => number) {
	const FixedDate = class extends Date {
		constructor(value?: string | number) {
			super(value ?? now);
		}
	};
	const compile = (node: ts.MethodDeclaration) => compileChannelMuteSource(
		`async function(${node.parameters.map(parameter => parameter.getText()).join(',')}) ${node.body!.getText()}`,
		{ Brackets, In, Date: FixedDate },
	);
	const methods = source('ChannelEntityService').statements.find(ts.isClassDeclaration)!;
	const packer: Record<string, unknown> = {
		channelsRepository: manager.getRepository(MiChannel), channelFollowingsRepository: manager.getRepository(MiChannelFollowing),
		channelFavoritesRepository: manager.getRepository(MiChannelFavorite), channelMutingRepository: manager.getRepository(MiChannelMuting),
		driveFilesRepository: manager.getRepository(MiDriveFile), notesRepository: manager.getRepository(MiNote),
		idService: { parse: (id: string) => ({ date: new Date(createdAtFromId(id)) }) },
		// The comparison supplies only public URL conversion; the literal packer reads the real file.
		driveFileEntityService: { getPublicUrl: (file: { url: string }) => file.url },
	};
	for (const name of ['pack', 'packMany']) {
		packer[name] = compile(methods.members.find(node => node.name?.getText() === name) as ts.MethodDeclaration).bind(packer);
	}
	const listMethod = channelMuteSource('ChannelMutingService').statements.find(ts.isClassDeclaration)!.members.find(node => node.name?.getText() === 'list') as ts.MethodDeclaration;
	const list = compile(listMethod).bind({ channelsRepository: manager.getRepository(MiChannel) });
	let endpoint: ts.Expression | undefined;

	function visit(node: ts.Node) {
		if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword) {
			endpoint = node.arguments[2];
		}
		ts.forEachChild(node, visit);
	}

	visit(source('list'));
	return compileChannelMuteSource(endpoint!.getText(), {}, {
		channelMutingService: { list }, channelEntityService: packer,
	}) as (params: object, actor: { id: string }) => Promise<Record<string, unknown>[]>;
}
