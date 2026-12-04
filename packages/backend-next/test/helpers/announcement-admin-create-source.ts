/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { MiAnnouncement, MiModerationLog, MiUser } from 'backend-upstream/entities';
import { compileInput } from '../../src/modules/access/public.js';
import type { EntityManager } from 'typeorm';
import type { Redis } from 'ioredis';
import type { Queue } from 'bullmq';

const manifest = JSON.parse(readFileSync(new URL('../fixtures/announcement-admin-create/manifest.json', import.meta.url), 'utf8')) as { upstreamCommit: string; files: Record<string, { sha256: string; fixture: string }> };

function source(name: string) {
	const text = readFileSync(new URL(`../fixtures/announcement-admin-create/${manifest.files[name].fixture}`, import.meta.url), 'utf8');
	if (manifest.upstreamCommit !== '8e07cf085adf7009583d234a208e30436f020e26' || createHash('sha256').update(text).digest('hex') !== manifest.files[name].sha256) {
		throw new Error(`Pinned announcement create source drift: ${name}`);
	}
	return ts.createSourceFile(`${name}.ts`, text, ts.ScriptTarget.Latest, true);
}

function find<T extends ts.Node>(file: ts.Node, predicate: (node: ts.Node) => node is T): T {
	let found: T | undefined;

	function visit(node: ts.Node) {
		if (predicate(node)) {
			found = node;
		}
		ts.forEachChild(node, visit);
	}

	visit(file);
	if (!found) {
		throw new Error('Pinned announcement create node missing');
	}
	return found;
}

function evaluate(text: string, bindings: Record<string, unknown> = {}) {
	const code = ts.transpileModule(`(${text})`, { compilerOptions: { target: ts.ScriptTarget.ES2022, alwaysStrict: false } }).outputText.replace(/;\s*$/, '');
	return new Function(...Object.keys(bindings), `return ${code}`)(...Object.values(bindings));
}

function variable(file: ts.SourceFile, name: string) {
	return evaluate(find(file, (node): node is ts.VariableDeclaration => ts.isVariableDeclaration(node) && node.name.getText() === name).initializer!.getText());
}

function method(file: ts.SourceFile, name: string) {
	const node = find(file, (node): node is ts.MethodDeclaration => ts.isMethodDeclaration(node) && node.name.getText() === name);
	return evaluate(`${node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.AsyncKeyword) ? 'async ' : ''}function(${node.parameters.map(p => p.getText()).join(',')}) ${node.body!.getText()}`);
}

/** Pinned endpoint, create, pack, queue and stream methods with real PG/Redis transports. */
export function createAnnouncementAdminCreateSource(manager: EntityManager, queue: Queue, redis: Redis, newId: () => string, createdAtFromId: (id: string) => number) {
	const file = source('create');
	const pending: Promise<unknown>[] = [];
	const queueFile = source('QueueService');
	const eventFile = source('GlobalEventService');
	const queueService = {
		systemQueue: queue,
		announcementArchiveJobId: method(queueFile, 'announcementArchiveJobId'),
		scheduleAnnouncementArchive: method(queueFile, 'scheduleAnnouncementArchive'),
	};
	const idService = { gen: newId, parse: (id: string) => ({ date: new Date(createdAtFromId(id)) }) };
	const receiver = {
		idService,
		announcementsRepository: manager.getRepository(MiAnnouncement).extend({ insertOne: method(source('miRepository'), 'insertOne') }), usersRepository: manager.getRepository(MiUser), queueService,
		announcementEntityService: { idService, pack: method(source('AnnouncementEntityService'), 'pack') },
		globalEventService: {
			config: { host: 'example.test' },
			redisForPub: { publish(channel: string, value: string) {
					pending.push(redis.publish(channel, value));
				} },
			publish: method(eventFile, 'publish'),
			publishMainStream: method(eventFile, 'publishMainStream'),
			publishBroadcastStream: method(eventFile, 'publishBroadcastStream'),
		},
		moderationLogService: { log(actor: { id: string }, type: string, info: unknown) {
			pending.push(manager.getRepository(MiModerationLog).insert({ id: newId(), userId: actor.id, type, info: JSON.parse(JSON.stringify(info)) }));
		} },
		create: method(source('AnnouncementService'), 'create'),
	};
	const call = find(file, (node): node is ts.CallExpression => ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword);
	const meta = variable(file, 'meta');
	class ApiError extends Error {
		constructor(body: { message: string }) {
			super(body.message);
			Object.assign(this, body);
		}
	}
	const callback = evaluate(`function() { return ${call.arguments[2].getText()}; }`, { ApiError, meta }).call({ announcementService: receiver });
	const validate = compileInput(variable(file, 'paramDef'));
	return { meta, call: async (raw: unknown, actorId: string) => callback(validate(raw), { id: actorId }), idle: () => Promise.all(pending.splice(0)) };
}
