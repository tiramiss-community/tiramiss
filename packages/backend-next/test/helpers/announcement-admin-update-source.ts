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
import type { Queue } from 'bullmq';

const manifest = JSON.parse(readFileSync(new URL('../fixtures/announcement-admin-update/manifest.json', import.meta.url), 'utf8')) as { upstreamCommit: string; files: Record<string, { sha256: string; fixture: string }> };

function source(name: string) {
	const text = readFileSync(new URL(`../fixtures/announcement-admin-update/${manifest.files[name].fixture}`, import.meta.url), 'utf8');
	if (manifest.upstreamCommit !== '8e07cf085adf7009583d234a208e30436f020e26' || createHash('sha256').update(text).digest('hex') !== manifest.files[name].sha256) {
		throw new Error(`Pinned announcement update source drift: ${name}`);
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
		throw new Error('Pinned announcement update node missing');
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

/** Literal endpoint/service/queue methods; real repositories and Redis, explicit audit transport. */
export function createAnnouncementAdminUpdateSource(manager: EntityManager, queue: Queue, newId: () => string) {
	const file = source('update');
	const pending: Promise<unknown>[] = [];
	const queueFile = source('QueueService');
	const queueService = {
		systemQueue: queue,
		announcementArchiveJobId: method(queueFile, 'announcementArchiveJobId'),
		clearAnnouncementArchive: method(queueFile, 'clearAnnouncementArchive'),
		scheduleAnnouncementArchive: method(queueFile, 'scheduleAnnouncementArchive'),
	};
	const receiver = {
		announcementsRepository: manager.getRepository(MiAnnouncement), usersRepository: manager.getRepository(MiUser), queueService,
		moderationLogService: { log(actor: { id: string }, type: string, info: unknown) {
			pending.push(manager.getRepository(MiModerationLog).insert({ id: newId(), userId: actor.id, type, info: JSON.parse(JSON.stringify(info)) }));
		} },
		update: method(source('AnnouncementService'), 'update'),
	};
	const call = find(file, (node): node is ts.CallExpression => ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword);
	const meta = variable(file, 'meta');
	class ApiError extends Error {
		constructor(body: { message: string }) {
			super(body.message);
			Object.assign(this, body);
		}
	}
	const callback = evaluate(`function() { return ${call.arguments[2].getText()}; }`, { ApiError, meta }).call({ announcementsRepository: receiver.announcementsRepository, announcementService: receiver });
	const validate = compileInput(variable(file, 'paramDef'));
	return { meta, call: async (raw: unknown, actorId: string) => callback(validate(raw), { id: actorId }), idle: () => Promise.all(pending.splice(0)) };
}
