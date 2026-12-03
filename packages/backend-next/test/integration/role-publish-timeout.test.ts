/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createConnection, createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { MiAccessToken, MiApp, MiMeta, MiModerationLog, MiRole, MiRoleAssignment, MiUser } from 'backend-upstream/entities';
import { connectResources } from '../../src/platform/connect-resources.js';
import { listenHttp, closeHttp } from '../../src/processes/http.js';
import type { Server } from 'node:http';
import { createRoleHttpApp } from '../../src/composition/role-http.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { createTestDatabase } from '../helpers/database.js';
import { seedRoleHttp } from '../helpers/role-http.js';
import type { Socket } from 'node:net';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
});
afterAll(async () => {
	await database?.close();
});

function observePublish() {
	const header = Buffer.from('*3\r\n$7\r\npublish\r\n');
	let tail: Buffer = Buffer.alloc(0);
	return (chunk: Buffer): boolean => {
		const bytes = Buffer.concat([tail, chunk]);
		const found = bytes.includes(header);
		tail = bytes.subarray(Math.max(0, bytes.length - header.length + 1));
		return found;
	};
}

test('PUBLISH command detection survives every receive boundary and ignores argument text', () => {
	const command = Buffer.from('*3\r\n$7\r\npublish\r\n$4\r\nhost\r\n$2\r\n{}\r\n');
	for (let split = 1; split < command.length; split++) {
		const observe = observePublish();
		const first = observe(command.subarray(0, split));
		expect(first || observe(command.subarray(split))).toBe(true);
	}
	expect(observePublish()(Buffer.from('*2\r\n$4\r\nPING\r\n$7\r\npublish\r\n'))).toBe(false);
});

test.each([['create', false], ['update', false], ['delete', false], ['create', true], ['startup failure', false]] as const)('reply-loss proxy handles %s without retained resources (fragmented=%s)', async (operation, fragmented) => {
	const sockets = new Set<Socket>();
	let dropped = false;
	const proxy = createServer(client => {
		const upstream = createConnection({ host: database.config.redisForPubsub.host ?? '127.0.0.1', port: database.config.redisForPubsub.port ?? 6379 });
		sockets.add(client);
		sockets.add(upstream);
		let mute = false;
		const observe = observePublish();
		client.on('data', bytes => {
			const buffer = Buffer.from(bytes);
			const boundary = buffer.toString().indexOf('publish');
			const pieces = fragmented && boundary >= 0 ? [buffer.subarray(0, boundary + 3), buffer.subarray(boundary + 3)] : [buffer];
			for (const piece of pieces) {
				if (observe(piece)) {
					mute = true;
					dropped = true;
				}
			}
			upstream.write(bytes);
		});
		upstream.on('data', bytes => {
			if (!mute) {
				client.write(bytes);
			}
		});
		client.on('error', () => {});
		upstream.on('error', () => {});
		client.on('close', () => {
				upstream.destroy();
				sockets.delete(client);
			});
		upstream.on('close', () => {
				client.destroy();
				sockets.delete(upstream);
			});
	});
	await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
	let resources: Awaited<ReturnType<typeof connectResources>> | undefined;
	let pending: Promise<Response> | undefined;
	let server: Server | undefined;
	try {
		if (operation === 'startup failure') {
			await expect(connectResources({ ...database.config, database: { ...database.config.database, port: 1 } }, createLogger('test', () => {}))).rejects.toThrow();
			return;
		}
		resources = await connectResources({ ...database.config, redisForPubsub: { ...database.config.redisForPubsub, port: (proxy.address() as { port: number }).port }, processes: { ...database.config.processes, startupTimeoutMs: 500 } }, createLogger('test', () => {}));
		for (const entity of [MiAccessToken, MiApp, MiRoleAssignment, MiModerationLog, MiRole, MiUser, MiMeta]) {
			await resources.dataSource.getRepository(entity).deleteAll();
		}
		const seeded = await seedRoleHttp(resources.dataSource);
		await resources.roleMaterials.readRoles();
		const invalidation = vi.spyOn(resources.roleMaterials.changes, 'invalidateLocal');
		server = await listenHttp(createRoleHttpApp(resources, database.config), { port: 0 });
		const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
		const input = operation === 'create' ? {
			name: 'timeout-created', description: '', color: null, iconUrl: null, target: 'manual', condFormula: {},
			isPublic: false, isModerator: false, isAdministrator: false, asBadge: false, canEditMembersByModerator: false, displayOrder: 0, policies: {},
		} : { roleId: seeded.roleId, name: 'timeout-updated' };
		pending = Promise.resolve(fetch(`${origin}/api/admin/roles/${operation}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, i: seeded.actors.root.token }) }));
		const outcome = await Promise.race([pending, delay(2000).then(() => 'still pending' as const)]);
		expect(dropped).toBe(true);
		expect(outcome).not.toBe('still pending');
		if (outcome === 'still pending') {
			return;
		}
		expect(outcome.status).toBe(operation === 'create' ? 200 : 204);
		expect(await resources.dataSource.getRepository(MiModerationLog).count()).toBe(1);
		if (operation === 'create') {
			expect(await resources.dataSource.getRepository(MiRole).countBy({ name: 'timeout-created' })).toBe(1);
		} else if (operation === 'delete') {
			expect(await resources.dataSource.getRepository(MiRole).findOneBy({ id: seeded.roleId })).toBeNull();
		} else {
			expect(await resources.dataSource.getRepository(MiRole).findOneByOrFail({ id: seeded.roleId })).toMatchObject({ name: 'timeout-updated' });
		}
		expect(invalidation).toHaveBeenCalledTimes(1);
		expect(await resources.failure).toMatchObject({ code: 'ROLE_PUBLISHER_ENDED' });
	} finally {
		try {
			await resources?.close();
			await pending;
			if (server) {
				await closeHttp(server);
			}
			await vi.waitFor(() => expect(sockets.size).toBe(0));
		} finally {
			for (const socket of sockets) {
				socket.destroy();
			}
			await new Promise<void>(resolve => proxy.close(() => resolve()));
			expect(proxy.listening).toBe(false);
		}
	}
});
