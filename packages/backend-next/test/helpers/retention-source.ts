/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';
import { IsNull, MoreThan } from 'typeorm';
import { MiRetentionAggregation, MiUser } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';
import type { Queue } from 'bullmq';
const directory = new URL('../fixtures/retention/', import.meta.url);

function source(name: string) {
	const manifest = JSON.parse(readFileSync(new URL('manifest.json', directory), 'utf8'));
	const entry = manifest.files[name];
	const bytes = readFileSync(new URL(entry.fixture, directory));
	if (createHash('sha256').update(bytes).digest('hex') !== entry.sha256) {
		throw Error(`Source hash mismatch: ${name}`);
	}
	return ts.createSourceFile(entry.path, bytes.toString(), ts.ScriptTarget.Latest, true);
}

export function createRetentionSource(manager: EntityManager, clock: () => number, newId: (time?: number) => string) {
	const sf = source('processor');
	const process = sf.statements.find(ts.isClassDeclaration)!.members.find(node => node.name?.getText(sf) === 'process') as ts.MethodDeclaration;
	class Clock extends Date {
		constructor(value?: number) {
			super(value ?? clock()); 
		}
		static override now() {
			return clock(); 
		}
	}
	const run = vm.runInNewContext(ts.transpile(`(async function() ${process.body!.getText(sf)})`, { target: ts.ScriptTarget.ES2022 }), {
		Date: Clock, IsNull, MoreThan, deepClone: structuredClone,
		isDuplicateKeyValueError: (error: { code?: string }) => error.code === '23505',
	});
	const pending: Promise<unknown>[] = [];
	const records = manager.getRepository(MiRetentionAggregation);
	return {
		process: () => run.call({
			logger: { info() {}, succ() {} }, idService: { gen: newId }, usersRepository: manager.getRepository(MiUser),
			retentionAggregationsRepository: {
				findBy: records.findBy.bind(records), insert: records.insert.bind(records),
				update: (...args: Parameters<typeof records.update>) => {
					const work = records.update(...args); pending.push(work); return work; 
				},
			},
		}) as Promise<void>,
		idle: async () => {
			await Promise.all(pending); 
		},
	};
}
export function readRetentionSource(manager: EntityManager) {
	const sf = source('endpoint');
	const constructor = sf.statements.find(ts.isClassDeclaration)!.members.find(ts.isConstructorDeclaration)!;
	let handler!: () => Promise<unknown>;
	const run = vm.runInNewContext(ts.transpile(`(function() ${constructor.body!.getText(sf).replace(/super\(/, 'capture(')})`, { target: ts.ScriptTarget.ES2022 }), { meta: {}, paramDef: {}, capture: (_meta: unknown, _params: unknown, callback: () => Promise<unknown>) => {
		handler = callback; 
	} });
	run.call({ retentionAggregationsRepository: manager.getRepository(MiRetentionAggregation) });
	return handler();
}
export async function scheduleRetentionSource(queue: Queue) {
	const sf = source('queue');
	const declarations = sf.statements.filter(ts.isVariableStatement).flatMap(node => [...node.declarationList.declarations]);
	const schedules = declarations.find(node => node.name.getText(sf) === 'REPEATABLE_SYSTEM_JOB_DEF')!.initializer!.getText(sf);
	const constructor = sf.statements.find(ts.isClassDeclaration)!.members.find(ts.isConstructorDeclaration)!;
	const run = vm.runInNewContext(ts.transpile(`(function() { const REPEATABLE_SYSTEM_JOB_DEF = ${schedules}; return (function() ${constructor.body!.getText(sf)}).call(this); })`, { target: ts.ScriptTarget.ES2022 }));
	const pending: Promise<unknown>[] = [];
	run.call({ systemQueue: { getJobSchedulers: async () => [], upsertJobScheduler(name: string, repeat: Parameters<Queue['upsertJobScheduler']>[1], template: Parameters<Queue['upsertJobScheduler']>[2]) {
		if (name === 'aggregateRetention') {
			pending.push(queue.upsertJobScheduler(name, repeat, template)); 
		}
	} } });
	await Promise.all(pending);
}
