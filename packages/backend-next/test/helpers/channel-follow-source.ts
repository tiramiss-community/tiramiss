/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { compileChannelMuteSource } from './channel-mute-source.js';

const hashes: Record<string, string> = {
	QueryService: '6eb0324d8f7d96bee6a0317bd77224051135dd49283a7f8b8c258c8ae5ae9357',
	followed: '55eb628485ab143c62edb7992c1767ac93bc1f36f2874a6fbaaa74bf1fb9103a',
	ChannelFollowingService: 'e764768c47c765c10ddd55b8b7a25844f2f391134b6c0ab315dbed6d723b516c',
	unfollow: 'bacf7e66d566be252d382de747777a1eab02192b8a2e38db7322390be00734a5',
	follow: '282d9939924cc6e10c4a9de80807a34e059d1b56849fe016dee7e09bbde661f2',
};

class IdentifiableError extends Error {
	constructor(
		readonly id: string,
		message: string,
	) {
		super(message);
	}
}

export function channelFollowSource(name: string) {
	const text = readFileSync(new URL(`../fixtures/channel-follow/${name}.ts.txt`, import.meta.url), 'utf8');
	if (createHash('sha256').update(text).digest('hex') !== hashes[name]) {
		throw Error(`Pinned channel follow source drift: ${name}`);
	}
	return ts.createSourceFile(`${name}.ts`, text, ts.ScriptTarget.Latest, true);
}

export function pinnedChannelFollowing(receiver: object) {
	const file = channelFollowSource('ChannelFollowingService');
	const declaration = file.statements.find(ts.isClassDeclaration)!;

	const target = receiver as Record<string, unknown>;
	for (const name of ['follow', 'unfollow', 'onMessage']) {
		const method = declaration.members.find((node) => node.name?.getText() === name) as ts.MethodDeclaration;
		target[name] = compileChannelMuteSource(
			`async function(${method.parameters.map((node) => node.getText()).join(',')}) ${method.body!.getText()}`,
			{ IdentifiableError, isDuplicateKeyValueError: (error: { code: string }) => error.code === '23505' },
		).bind(receiver);
	}
	return target as unknown as {
		follow(user: { id: string }, channel: { id: string }): Promise<void>;
		unfollow(user: { id: string }, channel: { id: string }): Promise<void>;
		onMessage(topic: string, data: string): Promise<void>;
	};
}

export function pinnedChannelEndpoint(operation: 'follow' | 'unfollow' | 'followed', receiver: object) {
	const file = channelFollowSource(operation);
	let callback: ts.Expression | undefined;

	function visit(node: ts.Node) {
		if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword) {
			callback = node.arguments[2];
		}
		ts.forEachChild(node, visit);
	}

	visit(file);
	const meta = file.statements
		.filter(ts.isVariableStatement)
		.flatMap((node) => node.declarationList.declarations)
		.find((node) => node.name.getText() === 'meta')!.initializer!;
	class ApiError extends Error {
		constructor(body: { message: string }) {
			super(body.message);
			Object.assign(this, body);
		}
	}

	return {
		callback: compileChannelMuteSource(
			callback!.getText(),
			{ meta: compileChannelMuteSource(meta.getText()), ApiError, IdentifiableError },
			receiver,
		) as (input: { channelId: string }, user: { id: string }) => Promise<void>,
		IdentifiableError,
	};
}

export function pinnedChannelPagination(idFromDate: (date: number) => string) {
	const declaration = channelFollowSource('QueryService').statements.find(ts.isClassDeclaration)!;
	const method = declaration.members.find(
		(node) => node.name?.getText() === 'makePaginationQuery',
	) as ts.MethodDeclaration;
	return compileChannelMuteSource(
		`function(${method.parameters.map((node) => node.getText()).join(',')}) ${method.body!.getText()}`,
	).bind({ idService: { gen: idFromDate } });
}
