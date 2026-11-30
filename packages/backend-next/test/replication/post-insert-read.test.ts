/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { setTimeout } from 'node:timers/promises';
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest';
import { DataSource } from 'typeorm';
import { MiFlash, MiRegistrationTicket, MiUser } from 'backend-upstream/entities';
import { createTestDatabase } from '../helpers/database.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createDataSource } from '../../src/platform/database/data-source.js';
import { readFromPrimary } from '../../src/platform/database/primary-read.js';
import { createFlashStore } from '../../src/platform/database/flash.js';
import { createInviteStore } from '../../src/platform/database/invites.js';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let source: DataSource;
let observer: DataSource;

async function waitForReplay(lsn: string) {
	for (let attempt = 0; attempt < 200; attempt++) {
		if ((await observer.query('SELECT pg_last_wal_replay_lsn() >= $1::pg_lsn AS "caughtUp"', [lsn]))[0].caughtUp) {
			return;
		}
		await setTimeout(25);
	}
	throw Error('standby did not replay primary WAL');
}

async function replay() {
	const [{ lsn }] = await source.query('SELECT pg_current_wal_flush_lsn() AS lsn');
	await waitForReplay(lsn);
}

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	const replica = { ...database.config.database, port: Number(process.env.BACKEND_NEXT_TEST_REPLICA_DB_PORT ?? 55433) };
	observer = await new DataSource({ type: 'postgres', ...replica, database: 'backend_next_test' }).initialize();
	// Use the bootstrap database until CREATE DATABASE has replayed.
	const primary = await new DataSource({ type: 'postgres', ...database.config.database }).initialize();
	try {
		const [{ lsn }] = await primary.query('SELECT pg_current_wal_flush_lsn() AS lsn');
		await waitForReplay(lsn);
	} finally {
		await primary.destroy();
	}
	source = await createDataSource({ ...database.config.database, replicas: [replica], extra: { max: 1 } }).initialize();
	await source.getRepository(MiUser).insert({ id: 'writer', username: 'writer', usernameLower: 'writer' });
	await source.query('CREATE FUNCTION change_flash_title() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.title = \'primary saved\'; RETURN NEW; END $$');
	await source.query('CREATE TRIGGER change_flash_title BEFORE INSERT ON flash FOR EACH ROW EXECUTE FUNCTION change_flash_title()');
	await source.query('CREATE FUNCTION change_invite_code() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.code = \'primary saved\'; RETURN NEW; END $$');
	await source.query('CREATE TRIGGER change_invite_code BEFORE INSERT ON registration_ticket FOR EACH ROW EXECUTE FUNCTION change_invite_code()');
	await replay();
});
afterEach(async () => {
	await observer?.query('SELECT pg_wal_replay_resume()');
	if (source) {
		await replay();
	}
});
afterAll(async () => {
	await source?.destroy();
	await observer?.destroy();
	await database?.close();
});

async function pauseReplay() {
	await observer.query('SELECT pg_wal_replay_pause()');
	await expect.poll(() => observer.query('SELECT pg_get_wal_replay_pause_state() AS state'), { timeout: 5000, interval: 25 }).toEqual([{ state: 'paused' }]);
}

test('Flash returns its primary saved row while ordinary reads stay on a paused physical standby', async () => {
	await pauseReplay();
	const store = createFlashStore(source, { url: 'https://example.test', createdAtFromId: () => 0 });
	const saved = await store.insert({ id: 'primaryflash', userId: 'writer', updatedAt: new Date(0), title: 'input', summary: '', script: '', permissions: [], visibility: 'private' });
	expect(saved.title).toBe('primary saved');
	expect(await store.find(saved.id)).toBeNull();
	expect(await readFromPrimary(source, manager => manager.getRepository(MiFlash).findOneByOrFail({ id: saved.id }))).toMatchObject({ title: 'primary saved' });
	// A one-connection primary pool remains available after the SELECT finishes.
	expect(await source.query('SELECT 1 AS ready')).toEqual([{ ready: 1 }]);
});
test('invite returns its primary saved row while ordinary reads stay on a paused physical standby', async () => {
	await pauseReplay();
	const store = createInviteStore(source, { url: 'https://example.test', createdAtFromId: () => 0 });
	const saved = await store.insert({ id: 'primaryinvite', code: 'input', createdById: 'writer', usedById: null, usedAt: null, expiresAt: null });
	expect(saved.code).toBe('primary saved');
	expect(await store.find(saved.id)).toBeNull();
	expect(await readFromPrimary(source, manager => manager.getRepository(MiRegistrationTicket).findOneByOrFail({ id: saved.id }))).toMatchObject({ code: 'primary saved' });
	expect(await source.query('SELECT 1 AS ready')).toEqual([{ ready: 1 }]);
});
