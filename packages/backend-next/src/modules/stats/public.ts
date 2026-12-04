/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
export interface PublicStatsPorts {
	readChart(series: 'notes' | 'users', span: 'hour', amount: 1, offset: null): Promise<Record<string, unknown>>;
	reactions(): Promise<number>;
	instances(): Promise<number>;
}

export async function readPublicStats(ports: PublicStatsPorts) {
	const notes = await ports.readChart('notes', 'hour', 1, null) as { local: { total: number[] }; remote: { total: number[] } };
	const users = await ports.readChart('users', 'hour', 1, null) as { local: { total: number[] }; remote: { total: number[] } };
	const [reactionsCount, instances] = await Promise.all([ports.reactions(), ports.instances()]);
	return {
		notesCount: notes.local.total[0] + notes.remote.total[0], originalNotesCount: notes.local.total[0],
		usersCount: users.local.total[0] + users.remote.total[0], originalUsersCount: users.local.total[0],
		reactionsCount, instances, driveUsageLocal: 0, driveUsageRemote: 0,
	};
}
