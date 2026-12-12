/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';
import { Ajv } from 'ajv';
import { In } from 'typeorm';
import manifest from '../fixtures/chat-rooms/manifest.json' with { type: 'json' };

export const chatRoomOperations = ['create', 'update', 'delete', 'show', 'owned'] as const;

type EndpointMetadata = {
	requireCredential: boolean;
	prohibitMoved?: boolean;
	kind: string;
	limit?: { duration: number; max: number };
	errors: Record<string, { code: string; id: string; message: string }>;
};

function source(path: keyof typeof manifest.files) {
	const entry = manifest.files[path];
	const bytes = readFileSync(new URL(`../fixtures/chat-rooms/${entry.fixture}`, import.meta.url));
	if (createHash('sha256').update(bytes).digest('hex') !== entry.sha256) {
		throw new Error(`Pinned source changed: ${path}`);
	}
	return ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
}

function evaluate<T>(text: string, globals: object = {}): T {
	return vm.runInNewContext(ts.transpile(text, { target: ts.ScriptTarget.ES2022 }), { In, Error, ...globals }) as T;
}

function methods(file: ts.SourceFile, names: readonly string[]) {
	const cls = file.statements.filter(ts.isClassDeclaration).find(node => node.members.some(member => member.name?.getText(file) === names[0]))!;
	return Object.fromEntries(names.map(name => {
		const declaration = cls.members.find(node => node.name?.getText(file) === name) as ts.MethodDeclaration;
		const parameters = declaration.parameters.map(parameter => parameter.getText(file)).join(',');
		const prefix = declaration.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.AsyncKeyword) ? 'async ' : '';
		return [name, evaluate<(...args: unknown[]) => unknown>(`(${prefix}function(${parameters}) ${declaration.body!.getText(file)})`)];
	}));
}

export function loadPinnedChatRooms() {
	const ajv = new Ajv({ useDefaults: true });
	ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);

	const endpoints = Object.fromEntries(chatRoomOperations.map(operation => {
		const file = source(`server/api/endpoints/chat/rooms/${operation}.ts`);
		const variables = file.statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : []);
		const initializer = (name: string) => variables.find(node => node.name.getText(file) === name)!.initializer!.getText(file);
		const meta = evaluate<EndpointMetadata>(`(${initializer('meta')})`, { ms: () => 86400000 });
		const validate = ajv.compile(evaluate<object>(`(${initializer('paramDef')})`));
		const ctor = file.statements.find(ts.isClassDeclaration)!.members.find(ts.isConstructorDeclaration)!;
		const call = (ctor.body!.statements[0] as ts.ExpressionStatement).expression as ts.CallExpression;
		const callback = call.arguments[2] as ts.ArrowFunction;
		const parameters = callback.parameters.map(parameter => parameter.getText(file)).join(',');
		class ApiError extends Error {
			constructor(details: { code: string; id: string; message: string }) {
				super(details.message);
				Object.assign(this, details);
			}
		}
		const run = evaluate<(this: object, params: object, user: object) => Promise<unknown>>(
			`(async function(${parameters}) ${callback.body.getText(file)})`, { meta, ApiError },
		);
		return [operation, { meta, validate, run }];
	}));

	const service = methods(source('core/ChatService.ts'), [
		'createRoom', 'findRoomById', 'findMyRoomById', 'hasPermissionToViewRoomInfo', 'isRoomMember', 'hasPermissionToDeleteRoom',
		'getOwnedRoomsWithPagination', 'updateRoom', 'deleteRoom', 'checkChatAvailability', 'getChatAvailability',
	]);
	const entity = methods(source('core/entities/ChatEntityService.ts'), ['packRoom', 'packRooms']);
	const query = methods(source('core/QueryService.ts'), ['makePaginationQuery']);
	return { endpoints, service, entity, query };
}
