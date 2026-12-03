/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';
import { In, LessThan } from 'typeorm';
import { MiUserIp, MiAntenna, MiRoleAssignment, MiReversiGame } from 'backend-upstream/entities';
import type { EntityManager } from 'typeorm';
import type { DailyCleanupDependencies } from '../../src/modules/maintenance/public.js';
/** Execute hashed literal upstream methods; clock, logger, DI and repositories are explicit bindings. */
export function createDailyCleanupSource(dependencies: DailyCleanupDependencies, database?: {
	manager: EntityManager;
	newId(now: number): string;
}) {
	const directory = new URL('../fixtures/daily-cleanup/', import.meta.url);
	const manifest = JSON.parse(readFileSync(new URL('manifest.json', directory), 'utf8'));
	const method = (name: string, member: string) => {
		const entry = manifest.files[name];
		const bytes = readFileSync(new URL(entry.fixture, directory));
		if (createHash('sha256').update(bytes).digest('hex') !== entry.sha256) {
			throw Error(`Source hash mismatch: ${name}`);
		}
		const sf = ts.createSourceFile(entry.path, bytes.toString(), ts.ScriptTarget.Latest, true);
		const declaration = sf.statements.find(ts.isClassDeclaration)!.members.find(node => node.name?.getText(sf) === member) as ts.MethodDeclaration;
		class Clock extends Date {
			constructor(value?: string | number) {
				super(value ?? dependencies.now());
			}
			static override now() {
				return dependencies.now();
			}
		}
		return vm.runInNewContext(ts.transpile(`(async function() ${declaration.body!.getText(sf)})`, { target: ts.ScriptTarget.ES2022 }), { Date: Clock, In, LessThan });
	};
	const pending = new Set<Promise<unknown>>();
	const track = <T>(work: Promise<T>): Promise<T> => {
		pending.add(work);
		void work.then(() => pending.delete(work), error => {
			pending.delete(work);
			dependencies.report(error);
		});
		return work;
	};
	const cleanGames = method('reversi', 'cleanOutdatedGames');
	const run = method('processor', 'process');
	const processor = {
		config: { deactivateAntennaThreshold: dependencies.deactivateAntennaThreshold },
		logger: { info() { }, succ() { } },
		userIpsRepository: { delete: (input: {
				createdAt: {
					value: Date;
				};
			}) => track(dependencies.deleteOldIps(input.createdAt.value)) },
		antennasRepository: { update: (input: {
				lastUsedAt: {
					value: Date;
				};
			}) => track(dependencies.deactivateAntennas(input.lastUsedAt.value)) },
		roleAssignmentsRepository: {
			createQueryBuilder() {
				return { where() {
						return this;
					}, andWhere() {
						return this;
					}, getMany: async () => (await dependencies.expiredRoleAssignmentIds(new Date(dependencies.now()))).map(id => ({ id })) };
			},
			delete: (input: {
				id: {
					value: string[];
				};
			}) => dependencies.deleteRoleAssignments(input.id.value),
		},
		reversiService: { cleanOutdatedGames: () => track(cleanGames.call({
				idService: { gen: (time: number) => time },
				reversiGamesRepository: { delete: (input: {
						id: {
							value: number;
						};
					}) => dependencies.deleteUnstartedGames(input.id.value) },
			})) },
	};
	if (database) {
		const ips = database.manager.getRepository(MiUserIp), antennas = database.manager.getRepository(MiAntenna), games = database.manager.getRepository(MiReversiGame);
		Object.assign(processor, {
			userIpsRepository: { delete: (input: Parameters<typeof ips.delete>[0]) => track(ips.delete(input)) },
			antennasRepository: { update: (...input: Parameters<typeof antennas.update>) => track(antennas.update(...input)) },
			roleAssignmentsRepository: database.manager.getRepository(MiRoleAssignment),
			reversiService: { cleanOutdatedGames: () => track(cleanGames.call({ idService: { gen: database.newId }, reversiGamesRepository: games })) },
		});
	}
	return { process: () => run.call(processor) as Promise<void>, idle: async () => {
			await Promise.allSettled([...pending]);
		} };
}

/** Literal pinned constructor schedules clean on real Redis; other schedulers and stale cleanup are scoped doubles. */
export async function scheduleDailyCleanupSource(queue: import('bullmq').Queue) {
	const directory = new URL('../fixtures/daily-cleanup/', import.meta.url);
	const manifest = JSON.parse(readFileSync(new URL('manifest.json', directory), 'utf8'));
	const entry = manifest.files.queue;
	const bytes = readFileSync(new URL(entry.fixture, directory));
	if (createHash('sha256').update(bytes).digest('hex') !== entry.sha256) {
		throw Error('Source hash mismatch: queue');
	}
	const sf = ts.createSourceFile(entry.path, bytes.toString(), ts.ScriptTarget.Latest, true);
	const constants = sf.statements.filter(ts.isVariableStatement).flatMap(statement => [...statement.declarationList.declarations]);
	const schedules = constants.find(node => node.name.getText(sf) === 'REPEATABLE_SYSTEM_JOB_DEF')!.initializer!.getText(sf);
	const constructor = sf.statements.find(ts.isClassDeclaration)!.members.find(ts.isConstructorDeclaration)!;
	const run = vm.runInNewContext(ts.transpile(`(function() { const REPEATABLE_SYSTEM_JOB_DEF = ${schedules}; return (function() ${constructor.body!.getText(sf)}).call(this); })`, { target: ts.ScriptTarget.ES2022 }));
	const pending: Promise<unknown>[] = [];
	run.call({ systemQueue: {
		upsertJobScheduler(name: string, repeat: import('bullmq').RepeatOptions, template: Parameters<import('bullmq').Queue['upsertJobScheduler']>[2]) {
			if (name === 'clean') {
				pending.push(queue.upsertJobScheduler(name, repeat, template));
			}
		},
		getJobSchedulers: async () => [],
	} });
	await Promise.all(pending);
}
