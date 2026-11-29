/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
export const USER_ONLINE_THRESHOLD = 1000 * 60 * 10;
export const USER_ACTIVE_THRESHOLD = 1000 * 60 * 60 * 24 * 3;

export function onlineStatus(user: { hideOnlineStatus: boolean; lastActiveDate: Date | null }, now: number): 'unknown' | 'online' | 'active' | 'offline' {
	if (user.hideOnlineStatus || user.lastActiveDate === null) {
		return 'unknown';
	}
	const elapsed = now - user.lastActiveDate.getTime();
	return elapsed < USER_ONLINE_THRESHOLD ? 'online' : elapsed < USER_ACTIVE_THRESHOLD ? 'active' : 'offline';
}

export interface SystemInformation {
	hostname: string;
	cpus: readonly { model: string }[];
	mem: { total: number };
	fs: readonly { size: number; used: number }[];
}

export function createPublicStatus(ports: {
	now(): number;
	countOnline(after: Date): Promise<number>;
	machineStatsEnabled(): Promise<boolean>;
	readSystemInfo(): Promise<SystemInformation>;
}) {
	return {
		ping: () => ({ pong: ports.now() }),
		onlineUsers: async () => ({ count: await ports.countOnline(new Date(ports.now() - USER_ONLINE_THRESHOLD)) }),
		serverInfo: async () => {
			if (!await ports.machineStatsEnabled()) {
				return { machine: '?', cpu: { model: '?', cores: 0 }, mem: { total: 0 }, fs: { total: 0, used: 0 } };
			}
			const facts = await ports.readSystemInfo();
			return { machine: facts.hostname, cpu: { model: facts.cpus[0].model, cores: facts.cpus.length }, mem: { total: facts.mem.total }, fs: { total: facts.fs[0].size, used: facts.fs[0].used } };
		},
	};
}
