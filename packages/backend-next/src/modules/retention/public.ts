/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
export interface RetentionRecord {
	id: string;
	userIds: string[];
	data: Record<string, number>;
}
export interface RetentionInsert {
	id: string;
	createdAt: Date;
	updatedAt: Date;
	dateKey: string;
	userIds: string[];
	usersCount: number;
}
export interface RetentionDependencies {
	now(): number;
	newId(time?: number): string;
	pastRecords(after: Date): Promise<RetentionRecord[]>;
	registeredUsers(afterId: string): Promise<string[]>;
	activeUsers(after: Date): Promise<string[]>;
	insert(row: RetentionInsert): Promise<void>;
	update(id: string, change: { updatedAt: Date; data: Record<string, number> }): Promise<void>;
	isDuplicate(error: unknown): boolean;
	report(error: unknown): void;
}
export function createRetentionAggregation(ports: RetentionDependencies) {
	const pending = new Set<Promise<void>>();
	return {
		async process(): Promise<void> {
			const now = new Date(ports.now());
			const dateKey = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
			const past = await ports.pastRecords(new Date(ports.now() - 31 * 86400000));
			const userIds = await ports.registeredUsers(ports.newId(ports.now() - 86400000));
			try {
				await ports.insert({ id: ports.newId(), createdAt: now, updatedAt: now, dateKey, userIds, usersCount: userIds.length });
			} catch (error) {
				if (ports.isDuplicate(error)) {
					return;
				}
				throw error;
			}
			const active = new Set(await ports.activeUsers(new Date(ports.now() - 86400000)));
			for (const record of past) {
				const data = { ...record.data, [dateKey]: record.userIds.filter(id => active.has(id)).length };
				// Upstream does not await historical writes; failure must not retry the cohort insert.
				const work = ports.update(record.id, { updatedAt: now, data }).catch(ports.report);
				pending.add(work);
				void work.then(() => pending.delete(work));
			}
		},
		async idle(): Promise<void> {
			await Promise.all([...pending]);
		},
	};
}
