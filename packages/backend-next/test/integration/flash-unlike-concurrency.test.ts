/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test } from 'vitest';
import { MiFlash, MiFlashLike, MiUser } from 'backend-upstream/entities';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import { loadPinnedFlash } from '../helpers/pinned-flash.js';
import type { Server } from 'node:http';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let resources: Awaited<ReturnType<typeof connectResources>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Server;
let url: string;
const pinned = loadPinnedFlash();
const token = 'bobtoken12345678';

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	resources = await connectResources(database.config, createLogger('flash-unlike-concurrency', () => {}));
	await resources.dataSource.getRepository(MiUser).insert([
		{ id: 'alice', username: 'alice', usernameLower: 'alice' },
		{ id: 'bob', username: 'bob', usernameLower: 'bob', token },
	]);
	app = createBackendHttpApp(resources, database.config);
	server = await listenHttp(app, { port: 0 });
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(async () => {
	if (server) {
		await closeHttp(server);
	}
	if (resources) {
		await resources.close();
	}
	if (database) {
		await database.close();
	}
});

async function seed() {
	await resources.dataSource.getRepository(MiFlash).deleteAll();
	await resources.dataSource.getRepository(MiFlash).insert({
		id: 'flash', userId: 'alice', title: 'one like', summary: '', script: '', permissions: [],
		visibility: 'private', likedCount: 1, updatedAt: new Date(0),
	});
	await resources.dataSource.getRepository(MiFlashLike).insert({ id: 'like', flashId: 'flash', userId: 'bob' });
}

async function state() {
	return {
		likes: await resources.dataSource.getRepository(MiFlashLike).countBy({ flashId: 'flash' }),
		likedCount: (await resources.dataSource.getRepository(MiFlash).findOneByOrFail({ id: 'flash' })).likedCount,
	};
}

async function together<T>(run: () => Promise<T>) {
	const blocker = resources.dataSource.createQueryRunner();
	await blocker.connect();
	await blocker.startTransaction();
	let pending: Promise<PromiseSettledResult<T>[]> | undefined;
	try {
		// SHARE permits both lookups but blocks DELETE until both callers selected the same like.
		await blocker.query('LOCK TABLE "flash_like" IN SHARE MODE');
		pending = Promise.allSettled([run(), run()]);
		const deadline = Date.now() + 5000;
		for (;;) {
			const waiting = await resources.dataSource.query(
				'SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = \'Lock\' AND query ILIKE $1',
				['%DELETE FROM "flash_like"%'],
			);
			if (waiting.length === 2) {
				break;
			}
			if (Date.now() >= deadline) {
				throw Error('both unlike calls did not reach the blocked DELETE boundary');
			}
			await new Promise(resolve => setTimeout(resolve, 10));
		}
		await blocker.commitTransaction();
		return await pending;
	} finally {
		if (blocker.isTransactionActive) {
			await blocker.rollbackTransaction();
		}
		await blocker.release();
		if (pending) {
			await pending;
		}
	}
}

async function request() {
	return fetch(`${url}/api/flash/unlike`, {
		method: 'POST', headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ i: token, flashId: 'flash' }),
	});
}

test('simultaneous unlike preserves pinned successful double-decrement after both callers selected one like', async () => {
	await seed();
	const flashes = resources.dataSource.getRepository(MiFlash);
	const likes = resources.dataSource.getRepository(MiFlashLike);
	const countTasks: Promise<unknown>[] = [];
	const deleted: number[] = [];
	const runSource = () => pinned.endpoints.unlike.run.call({
		flashsRepository: {
			findOneBy: flashes.findOneBy.bind(flashes),
			decrement: (...args: Parameters<typeof flashes.decrement>) => {
				const task = flashes.decrement(...args);
				countTasks.push(task);
				void task.catch(() => {});
				return task;
			},
		},
		flashLikesRepository: {
			findOneBy: likes.findOneBy.bind(likes),
			async delete(id: string) {
				const result = await likes.delete(id);
				deleted.push(result.affected ?? 0);
				return result;
			},
		},
	}, { flashId: 'flash' }, { id: 'bob' }) as Promise<void>;

	const sourceResults = await together(runSource);
	expect(sourceResults.map(result => result.status)).toEqual(['fulfilled', 'fulfilled']);
	await Promise.all(countTasks);
	expect(deleted.sort()).toEqual([0, 1]);
	const sourceState = await state();
	expect(sourceState).toEqual({ likes: 0, likedCount: -1 });
	await expect(runSource()).rejects.toMatchObject({ code: 'NOT_LIKED', id: '755f25a7-9871-4f65-9f34-51eaad9ae0ac' });
	expect(await state()).toEqual(sourceState);

	await seed();
	const responses = await together(request);
	for (const result of responses) {
		expect(result.status).toBe('fulfilled');
		if (result.status === 'fulfilled') {
			expect(result.value.status).toBe(204);
		}
	}
	await drainHttpAppWork(app);
	expect(await state()).toEqual(sourceState);
	const retry = await request();
	expect(retry.status).toBe(400);
	expect((await retry.json()).error).toMatchObject({ code: 'NOT_LIKED', id: '755f25a7-9871-4f65-9f34-51eaad9ae0ac' });
	expect(await state()).toEqual(sourceState);
});
