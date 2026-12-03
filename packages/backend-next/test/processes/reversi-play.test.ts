/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { WebSocket } from 'ws';
import { Redis } from 'ioredis';
import { MiUser, MiUserProfile, MiMeta, MiReversiGame } from 'backend-upstream/entities';
import { createTestDatabase } from '../helpers/database.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createDataSource } from '../../src/platform/database/data-source.js';
import { createIdCodec } from '../../src/platform/id-codec.js';
import { configuration, freePort, launch } from '../helpers/process.js';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let source: ReturnType<typeof createDataSource>;
let redis: Redis;
const token = (id: string) => id.padEnd(16, '0');
const map = ['--------', '--------', '--------', '---wb---', '---bw---', '--------', '--------', '--------'];
beforeAll(async () => {
	database = await createTestDatabase(); await migrateDatabase(database.config.database);
	source = await createDataSource(database.config.database).initialize(); redis = new Redis(database.config.redis);
	await source.getRepository(MiMeta).insert({ id: 'singleton' });
	await source.getRepository(MiUser).insert(['alice', 'bob'].map(id => ({ id, username: id, usernameLower: id, token: token(id) })));
	await source.getRepository(MiUserProfile).insert(['alice', 'bob'].map(userId => ({ userId })));
});
afterAll(async () => {
 await redis?.quit(); await source?.destroy(); await database?.close(); 
});

async function websocket(port: number, gameId: string, actor: string) {
	const socket = new WebSocket(`ws://127.0.0.1:${port}/streaming?i=${token(actor)}`);
	const events: any[] = [];
	socket.on('message', data => events.push(JSON.parse(data.toString())));
	await new Promise<void>((resolve, reject) => {
 socket.once('open', resolve); socket.once('error', reject); 
});
	socket.send(JSON.stringify({ type: 'connect', body: { id: 'g', channel: 'reversiGame', params: { gameId }, pong: true } }));
	await vi.waitFor(() => expect(events).toContainEqual({ type: 'connected', body: { id: 'g' } }));
	return { socket, events, command(type: string, body: unknown) {
 socket.send(JSON.stringify({ type: 'ch', body: { id: 'g', type, body } })); 
} };
}

for (const isStarted of [true, false]) {
	test(`SIGTERM and restart retain Redis turn deadlines and cancel pending local starts; started=${isStarted}`, async () => {
		const gameId = createIdCodec('aidx').newId(Date.now());
		await source.getRepository(MiReversiGame).insert({ id: gameId, user1Id: 'alice', user2Id: 'bob', map, logs: [], bw: '1', black: isStarted ? 1 : null, isStarted, startedAt: isStarted ? new Date() : null, timeLimitForEachTurn: 90 });
		if (isStarted) {
await redis.setex(`reversi:game:turnTimer:${gameId}:1`, 90, '');
}
		const port = await freePort();
		const config = await configuration({ ...database.config, http: { port }, processes: { ...database.config.processes, shutdownTimeoutMs: 5000 } });
		let process = launch('built/entrypoints/http.js', config.path);
		let a: Awaited<ReturnType<typeof websocket>> | undefined;
		let b: Awaited<ReturnType<typeof websocket>> | undefined;
		try {
			await process.ready;
			a = await websocket(port, gameId, 'alice'); b = await websocket(port, gameId, 'bob');
			if (isStarted) {
				a.command('putStone', { pos: 19, id: 'before-stop' });
				await vi.waitFor(async () => expect(JSON.parse((await redis.get(`reversi:game:cache:${gameId}`))!).logs).toHaveLength(1));
				expect((await source.getRepository(MiReversiGame).findOneByOrFail({ id: gameId })).logs).toEqual([]);
			} else {
				a.command('ready', true);
				await vi.waitFor(async () => expect(JSON.parse((await redis.get(`reversi:game:cache:${gameId}`))!).user1Ready).toBe(true));
				b.command('ready', true);
				await vi.waitFor(async () => expect(JSON.parse((await redis.get(`reversi:game:cache:${gameId}`))!).user2Ready).toBe(true));
			}
			process.child.kill('SIGTERM');
			expect((await process.exit).code, process.output()).toBe(0);
			if (isStarted) {
				await redis.pexpire(`reversi:game:turnTimer:${gameId}:0`, 50);
				await vi.waitFor(async () => expect(await redis.exists(`reversi:game:turnTimer:${gameId}:0`)).toBe(0));
			}
			process = launch('built/entrypoints/http.js', config.path); await process.ready;
			a.socket.terminate(); b.socket.terminate();
			a = await websocket(port, gameId, 'alice');
			if (isStarted) {
				a.command('claimTimeIsUp', null);
				await vi.waitFor(() => expect(a!.events.some(event => event.body?.type === 'ended')).toBe(true));
				const row = await source.getRepository(MiReversiGame).findOneByOrFail({ id: gameId });
				expect(row).toMatchObject({ isEnded: true, timeoutUserId: 'bob', winnerId: 'alice' }); expect(row.logs).toHaveLength(1);
			} else {
				await new Promise(resolve => setTimeout(resolve, 3200));
				expect((await source.getRepository(MiReversiGame).findOneByOrFail({ id: gameId })).isStarted).toBe(false);
				expect(await redis.exists(`reversi:game:turnTimer:${gameId}:1`)).toBe(0);
			}
			process.child.kill('SIGTERM'); expect((await process.exit).code, process.output()).toBe(0);
		} finally {
 a?.socket.terminate(); b?.socket.terminate(); await process.close(); await config.close(); 
}
	});
}
