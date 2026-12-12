/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { expect, test } from 'vitest';
import { MiChatRoom, MiMeta, MiUser } from 'backend-upstream/entities';
import { DataSource } from 'typeorm';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { createTestLogger } from '../helpers/logger.js';
import { createTestDatabase } from '../helpers/database.js';
import { loadPinnedChatRooms } from '../helpers/pinned-chat-rooms.js';
import { createPinnedDatabaseSource } from '../helpers/pinned-database-source.js';

async function waitForReplay(primary: DataSource, observer: DataSource) {
	const [{ lsn }] = await primary.query('SELECT pg_current_wal_flush_lsn() AS lsn');
	await expect.poll(async () => {
		const [{ caughtUp }] = await observer.query('SELECT pg_last_wal_replay_lsn() >= $1::pg_lsn AS "caughtUp"', [lsn]);
		return caughtUp;
	}, { timeout: 5000, interval: 25 }).toBe(true);
}

test('chat creation writes to the primary while room reads follow the replay position', async () => {
	const database = await createTestDatabase();
	const primaryConfig = database.config.database;
	const replica = { ...primaryConfig, port: Number(process.env.BACKEND_NEXT_TEST_REPLICA_DB_PORT ?? 55433) };
	const config = { ...primaryConfig, replicas: [replica] };
	const runtime = { ...database.config, database: config };
	const primary = new DataSource({ type: 'postgres', ...primaryConfig });
	const observer = new DataSource({ type: 'postgres', ...replica, database: 'backend_next_test' });
	const upstream = createPinnedDatabaseSource(config);
	let resources: Awaited<ReturnType<typeof connectResources>> | undefined;
	try {
		await migrateDatabase(primaryConfig);
		await primary.initialize();
		await observer.initialize();
		await waitForReplay(primary, observer);
		resources = await connectResources(runtime, createTestLogger('chat-rooms-replication'));
		await upstream.initialize();
		const roomMethods = loadPinnedChatRooms();
		const upstreamRoomRead = {
			chatRoomsRepository: upstream.getRepository(MiChatRoom),
			queryService: roomMethods.query,
		};
		const userId = createIdCodec(runtime.id).newId(Date.now());
		const token = 'chatreplica01234';
		await resources.dataSource.getRepository(MiMeta).upsert({ id: 'x' }, ['id']);
		await resources.dataSource.getRepository(MiUser).insert({ id: userId, username: 'chatreplica', usernameLower: 'chatreplica', token });
		await waitForReplay(primary, observer);
		const app = createBackendHttpApp(resources, runtime);
		const call = (operation: string, input: object) => app.request(`/api/chat/rooms/${operation}`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ i: token, ...input }),
		});

		let roomId: string;
		await observer.query('SELECT pg_wal_replay_pause()');
		try {
			await expect.poll(() => observer.query('SELECT pg_get_wal_replay_pause_state() AS state')).toEqual([{ state: 'paused' }]);
			const created = await call('create', { name: 'Room created during replay pause' });
			expect(created.status, await created.clone().text()).toBe(200);
			roomId = (await created.json()).id;
			expect(await primary.query('SELECT id FROM chat_room WHERE id = $1', [roomId])).toEqual([{ id: roomId }]);
			expect(await roomMethods.service.findRoomById.call(upstreamRoomRead, roomId)).toBeNull();
			expect(await roomMethods.service.findMyRoomById.call(upstreamRoomRead, userId, roomId)).toBeNull();
			expect(await roomMethods.service.getOwnedRoomsWithPagination.call(upstreamRoomRead, userId, 30, null, null)).toEqual([]);
			for (const operation of ['show', 'update']) {
				const response = await call(operation, { roomId, name: 'Pending update' });
				expect(response.status).toBe(400);
				expect(await response.json()).toHaveProperty('error.code', 'NO_SUCH_ROOM');
			}
			const owned = await call('owned', {});
			expect(owned.status).toBe(200);
			expect(await owned.json()).toEqual([]);
		} finally {
			await observer.query('SELECT pg_wal_replay_resume()');
		}
		await waitForReplay(primary, observer);
		expect(await roomMethods.service.findRoomById.call(upstreamRoomRead, roomId)).toHaveProperty('id', roomId);
		const shown = await call('show', { roomId });
		expect(shown.status).toBe(200);
		expect(await shown.json()).toHaveProperty('id', roomId);
		const owned = await call('owned', {});
		expect(await owned.json()).toMatchObject([{ id: roomId }]);
	} finally {
		if (upstream.isInitialized) {
			await upstream.destroy();
		}
		await resources?.close();
		if (primary.isInitialized) {
			await primary.destroy();
		}
		if (observer.isInitialized) {
			await observer.destroy();
		}
		await database.close();
	}
});
