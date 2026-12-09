/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { compileChannelMuteSource, createPinnedChannelMuteService } from './channel-mute-source.js';
import { userMuteService } from './user-mute-source.js';
import { In } from 'typeorm';
import { MiMuting, MiChannelMuting } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';
import type { Queue } from 'bullmq';

function fixedFile(path: string, hash: string) {
	const bytes = readFileSync(new URL(path, import.meta.url));
	if (createHash('sha256').update(bytes).digest('hex') !== hash) {
		throw Error(`Pinned expired mutings source drift: ${path}`);
	}
	return ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
}

export function expiredMutingsSource(manager: EntityManager, now: number, userRefresh: (id: string) => Promise<void>, channelRefresh: (id: string) => Promise<void>) {
	const file = fixedFile('../fixtures/expired-mutings/processor.ts.txt', '639d06459fc72bd0b6831c90cda328749345d313e9fbc92166a37ae7ede47c94');
	const method = file.statements.find(ts.isClassDeclaration)!.members.find(node => node.name?.getText() === 'process') as ts.MethodDeclaration;
	const FixedDate = class extends Date {
		constructor() {
 super(now); 
}
	};
	const mutings = manager.getRepository(MiMuting);
	return compileChannelMuteSource(`async function() ${method.body!.getText()}`, { Date: FixedDate }).bind({
		logger: { info() {}, succ() {} }, mutingsRepository: mutings,
		userMutingService: userMuteService('UserMutingService', { mutingsRepository: mutings, cacheService: { userMutingsCache: { refresh: userRefresh } } }, { In }),
		channelMutingService: createPinnedChannelMuteService(manager.getRepository(MiChannelMuting), { refresh: channelRefresh }, now, { In }),
	}) as () => Promise<void>;
}
export async function scheduleExpiredMutingsSource(queue: Queue) {
	const file = fixedFile('../fixtures/retention/queue.ts.txt', 'abf3324184849ca3d1dbcd27004535eb42a835f36fd54d8b6b5a47d41d0b2333');
	const declaration = file.statements.filter(ts.isVariableStatement).flatMap(node => [...node.declarationList.declarations]).find(node => node.name.getText() === 'REPEATABLE_SYSTEM_JOB_DEF')!;
	const constructor = file.statements.find(ts.isClassDeclaration)!.members.find(ts.isConstructorDeclaration)!;
	const run = compileChannelMuteSource(`function() { const REPEATABLE_SYSTEM_JOB_DEF = ${declaration.initializer!.getText()}; return (function() ${constructor.body!.getText()}).call(this); }`);
	const pending: Promise<unknown>[] = [];
	run.call({ systemQueue: { getJobSchedulers: async () => [], upsertJobScheduler(name: string, repeat: Parameters<Queue['upsertJobScheduler']>[1], template: Parameters<Queue['upsertJobScheduler']>[2]) {
		if (name === 'checkExpiredMutings') {
pending.push(queue.upsertJobScheduler(name, repeat, template));
}
	} } });
	await Promise.all(pending);
}
