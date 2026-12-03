/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
export interface DailyCleanupDependencies {
	now(): number;
	deactivateAntennaThreshold: number;
	deleteOldIps(before: Date): Promise<void>;
	deactivateAntennas(before: Date): Promise<void>;
	expiredRoleAssignmentIds(now: Date): Promise<string[]>;
	deleteRoleAssignments(ids: string[]): Promise<void>;
	deleteUnstartedGames(before: number): Promise<void>;
	report(error: unknown): void;
}
/** IPs, antennas and games retain upstream's non-awaited job boundary. */
export function createDailyCleanup(dependencies: DailyCleanupDependencies) {
	const pending = new Set<Promise<void>>();
	const background = (work: Promise<void>) => {
		const tracked = work.catch(error => {
			dependencies.report(error);
		});
		pending.add(tracked);
		void tracked.then(() => pending.delete(tracked));
	};
	return {
		async process(): Promise<void> {
			background(dependencies.deleteOldIps(new Date(dependencies.now() - 90 * 86400000)));
			if (dependencies.deactivateAntennaThreshold > 0) {
				background(dependencies.deactivateAntennas(new Date(dependencies.now() - dependencies.deactivateAntennaThreshold)));
			}
			const expired = await dependencies.expiredRoleAssignmentIds(new Date(dependencies.now()));
			if (expired.length) {
				await dependencies.deleteRoleAssignments(expired);
			}
			background(dependencies.deleteUnstartedGames(dependencies.now() - 600000));
		},
		async idle(): Promise<void> {
			await Promise.all([...pending]);
		},
	};
}
