/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test, vi } from 'vitest';
import { createPublicStatus, onlineStatus } from '../../../src/modules/public-status/public.js';
import { publicStatusSource, publicStatusSourceConstants, publicStatusSourceMetadata, sourceOnlineStatus } from '../../helpers/public-status-source.js';
import observations from '../../../../../docs/superpowers/compatibility/public-status/observations.json' with { type: 'json' };
import { createPublicStatusApi } from '../../../src/http/public-status-api.js';
import { createLogger } from '../../../src/platform/logger.js';

const now = 1780000000000;
const facts = { hostname: 'public-machine', cpus: [{ model: 'first cpu' }, { model: 'second cpu' }], mem: { total: 4096 }, fs: [{ size: 8192, used: 2048 }, { size: 16384, used: 0 }] };
const ports = () => ({ now: () => now, countOnline: vi.fn(async (_after: Date) => 3), machineStatsEnabled: vi.fn(async () => true), readSystemInfo: vi.fn(async () => facts) });

test('ping uses explicit milliseconds and count uses strict online cutoff without filtering user classes', async () => {
	const dependencies = ports();
	const app = createPublicStatus(dependencies);
	expect(app.ping()).toEqual({ pong: now });
	expect(await app.onlineUsers()).toEqual({ count: 3 });
	expect(dependencies.countOnline).toHaveBeenCalledWith(new Date(now - 600000));
});

test('server-info exposes only the first CPU and filesystem and total memory', async () => {
	expect(await createPublicStatus(ports()).serverInfo()).toEqual({ machine: 'public-machine', cpu: { model: 'first cpu', cores: 2 }, mem: { total: 4096 }, fs: { total: 8192, used: 2048 } });
});

test('disabled machine statistics do not consult the operating system', async () => {
	const dependencies = ports();
	dependencies.machineStatsEnabled.mockResolvedValue(false);
	expect(await createPublicStatus(dependencies).serverInfo()).toEqual({ machine: '?', cpu: { model: '?', cores: 0 }, mem: { total: 0 }, fs: { total: 0, used: 0 } });
	expect(dependencies.readSystemInfo).not.toHaveBeenCalled();
});

for (const field of ['countOnline', 'machineStatsEnabled', 'readSystemInfo'] as const) {
	test(`${field} errors propagate instead of manufacturing zero statistics`, async () => {
		const dependencies = ports();
		dependencies[field].mockRejectedValue(new Error('unavailable'));
		await expect(field === 'countOnline' ? createPublicStatus(dependencies).onlineUsers() : createPublicStatus(dependencies).serverInfo()).rejects.toThrow('unavailable');
	});
}

for (const [elapsed, expected] of [[-1, 'online'], [599999, 'online'], [600000, 'active'], [600001, 'active'], [259199999, 'active'], [259200000, 'offline'], [259200001, 'offline']] as const) {
	test(`online status at elapsed ${elapsed} is ${expected}`, () => {
		expect(onlineStatus({ hideOnlineStatus: false, lastActiveDate: new Date(now - elapsed) }, now)).toBe(expected);
	});
}

test('hidden and missing activity dates stay unknown', () => {
	expect(onlineStatus({ hideOnlineStatus: true, lastActiveDate: new Date(now) }, now)).toBe('unknown');
	expect(onlineStatus({ hideOnlineStatus: false, lastActiveDate: null }, now)).toBe('unknown');
});

for (const sample of observations.statuses) {
	test(`shared user projection equals literal pinned method at elapsed ${sample.elapsed}`, () => {
		const user = { hideOnlineStatus: false, lastActiveDate: new Date(now - sample.elapsed) };
		expect(onlineStatus(user, now)).toBe(sourceOnlineStatus(user, now));
	});
}

for (const enabled of [false, true]) {
	test(`public fields match pinned callback with explicit system facts; enabled=${enabled}`, async () => {
		const dependencies = ports();
		dependencies.machineStatsEnabled.mockResolvedValue(enabled);
		const source = publicStatusSource('server-info', { serverSettings: { enableServerMachineStats: enabled } }, {
			os: { hostname: () => facts.hostname, cpus: () => facts.cpus },
			require: () => ({ mem: async () => facts.mem, fsSize: async () => facts.fs }),
		});
		expect(await createPublicStatus(dependencies).serverInfo()).toEqual(await source());
	});
}

test('ping and online cutoff constants match the pinned callbacks', async () => {
	expect(createPublicStatus(ports()).ping()).toEqual(await publicStatusSource('ping', {}, { Date: { now: () => now } })());
	expect(publicStatusSourceConstants()).toMatchObject({ USER_ONLINE_THRESHOLD: 600000, USER_ACTIVE_THRESHOLD: 259200000, MAX_NOTE_TEXT_LENGTH: 3000, DB_MAX_NOTE_TEXT_LENGTH: 8192, DB_MAX_IMAGE_COMMENT_LENGTH: 512 });
});

for (const operation of ['ping', 'server-info', 'get-online-users-count'] as const) {
	test(`${operation} GET and cache behavior matches pinned metadata`, async () => {
		const app = createPublicStatusApi(createPublicStatus(ports()), { authenticate: async () => null, logger: createLogger('test', () => {}) });
		const meta = publicStatusSourceMetadata(operation);
		const get = await app.request(`/api/${operation}`);
		expect(get.status).toBe(meta.allowGet ? 200 : 405);
		expect(get.headers.get('Cache-Control')).toBe(meta.allowGet ? `public, max-age=${meta.cacheSec}` : 'private, max-age=0, must-revalidate');
		const post = await app.request(`/api/${operation}`, { method: 'POST', body: '{}' });
		expect(post.status).toBe(200);
		expect(post.headers.get('Cache-Control')).toBe('private, max-age=0, must-revalidate');
		const tokenGet = await app.request(`/api/${operation}?i=token`);
		expect(tokenGet.headers.get('Cache-Control')).toBe('private, max-age=0, must-revalidate');
	});
}

test('empty CPU/filesystem arrays and system call rejection fail like the source callback', async () => {
	for (const scenario of ['cpu', 'fs', 'mem failure', 'fs failure']) {
		const current = { ...facts, cpus: scenario === 'cpu' ? [] : facts.cpus, fs: scenario === 'fs' ? [] : facts.fs };
		const error = new Error('system unavailable');
		const mem = async () => {
			if (scenario === 'mem failure') {
				throw error;
			}
			return current.mem;
		};
		const fsSize = async () => {
			if (scenario === 'fs failure') {
				throw error;
			}
			return current.fs;
		};
		await expect(publicStatusSource('server-info', { serverSettings: { enableServerMachineStats: true } }, { os: { hostname: () => current.hostname, cpus: () => current.cpus }, require: () => ({ mem, fsSize }) })()).rejects.toThrow();
		const dependencies = ports();
		dependencies.readSystemInfo.mockImplementation(async () => ({ ...current, mem: await mem(), fs: await fsSize() }));
		const api = createPublicStatusApi(createPublicStatus(dependencies), { authenticate: async () => null, logger: createLogger('test', () => {}) });
		const response = await api.request('/api/server-info');
		expect(response.status).toBe(500);
		expect(response.headers.get('Cache-Control')).toBe('private, max-age=0, must-revalidate');
		expect(await response.json()).toHaveProperty('error.code', 'INTERNAL_ERROR');
	}
});
