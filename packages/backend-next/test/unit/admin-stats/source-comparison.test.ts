/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { expect, test, vi, afterEach } from 'vitest';
import * as os from 'node:os';
import * as si from 'systeminformation';
import { createAdminStats } from '../../../src/modules/admin-stats/public.js';
import { createAccessRequest } from '../../../src/modules/access/public.js';
import { readAdminServerInfo } from '../../../src/platform/admin-server-info.js';
import type { DataSource } from 'typeorm';
import type { Redis } from 'ioredis';

vi.mock('node:os', async importOriginal => ({ ...await importOriginal<object>(), hostname: vi.fn(() => 'fixed-machine'), platform: vi.fn(() => 'linux'), cpus: vi.fn(() => [{ model: 'fixed-cpu' }, { model: 'fixed-cpu' }]) }));
vi.mock('systeminformation', () => ({ mem: vi.fn(async () => ({ total: 8589934592 })), fsSize: vi.fn(async () => [{ size: 123456789, used: 654321 }]), networkInterfaceDefault: vi.fn(async () => 'eth-fixed') }));
const fixture = JSON.parse(readFileSync(new URL('../../../../../docs/superpowers/compatibility/admin-stats/observations.json', import.meta.url), 'utf8'));
afterEach(() => vi.clearAllMocks());
for (const entry of fixture.observations) {
	test(`pinned callback comparison: ${entry.endpoint}/${entry.mode}`, async () => {
		const facts = { isSuspended: false, isAdministrator: true, isModerator: true };
		const rows = entry.mode === 'empty' ? [] : entry.endpoint === 'get-index-stats' ? fixture.observations[0].result : [{ table: 'note', count: '-1', size: '32768' }, { table: 'user', count: '12.8', size: '65536' }];
		const query = async () => {
			if (entry.mode === 'db-error') {
				throw new Error('permission denied');
			}
			return [{ server_version: '18.0' }];
		};
		const redis = { info: async () => {
			if (entry.mode === 'redis-error') {
				throw new Error('redis unavailable');
			}
			return entry.mode === 'missing-redis-version' ? '# Server\r\n' : '# Server\r\nredis_version:8.0.0\r\n';
		} } as unknown as Redis;
		if (entry.mode === 'empty-fs') {
			vi.mocked(si.fsSize).mockResolvedValueOnce([]);
		}
		if (entry.mode === 'empty-cpus') {
			vi.mocked(os.cpus).mockReturnValueOnce([]);
		}
		if (entry.mode === 'system-error') {
			vi.mocked(si.mem).mockRejectedValueOnce(new Error('system unavailable'));
		}
		const readRows = async () => {
			if (entry.mode === 'db-error') {
				throw new Error('permission denied');
			}
			return rows;
		};
		const stats = createAdminStats({ authorizationFacts: async () => facts, indexes: readRows, tables: readRows, serverInfo: () => readAdminServerInfo({ query } as unknown as DataSource, redis) });
		const access = createAccessRequest({ requireCredential: true, requireAdmin: true }, { userId: 'root', native: true });
		const result = entry.endpoint === 'get-index-stats' ? stats.indexes(access, {}) : entry.endpoint === 'get-table-stats' ? stats.tables(access, {}) : stats.serverInfo(access, {});
		if (entry.error) {
			await expect(result).rejects.toMatchObject(entry.error);
		} else {
			const expected = structuredClone(entry.result);
			if (entry.endpoint === 'server-info') {
				expected.node = process.version;
			}
			expect(JSON.parse(JSON.stringify(await result))).toEqual(expected);
		}
	});
}
