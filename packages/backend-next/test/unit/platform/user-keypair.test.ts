/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createPrivateKey, generateKeyPairSync } from 'node:crypto';
import { DataSource } from 'typeorm';
import { expect, test, vi } from 'vitest';
import { entities } from 'backend-upstream/entities';
import { createUserKeypairReader } from '../../../src/platform/user-keypair.js';
import type { Redis } from 'ioredis';

const legacy = generateKeyPairSync('rsa', {
	modulusLength: 2048,
	publicKeyEncoding: { type: 'spki', format: 'pem' },
	privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
});
const upgraded = createPrivateKey(legacy.privateKey).export({ type: 'pkcs8', format: 'pem' }) as string;

/** Names a value, so that a failing assertion never prints key material. */
function nameOf(value: unknown): unknown {
	return value === legacy.privateKey ? 'legacy' : value === upgraded ? 'upgraded' : value === legacy.publicKey ? 'public' : value === 'alice' ? value : 'other';
}

/** Answers the SELECT with one stored row and records the UPDATE that TypeORM would send to PostgreSQL. */
async function fixture(privateKey: string, onUpdate: () => Promise<void> = async () => {}) {
	const source = new DataSource({ type: 'postgres', entities });
	await (source as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();
	const row: Record<string, string> = { userId: 'alice', publicKey: legacy.publicKey, privateKey };
	const updates: string[] = [];
	const createQueryRunner = source.createQueryRunner.bind(source);
	vi.spyOn(source, 'createQueryRunner').mockImplementation(mode => {
		const runner = createQueryRunner(mode);
		vi.spyOn(runner, 'query').mockImplementation(async (sql, parameters) => {
			if (sql.startsWith('UPDATE')) {
				updates.push(sql.replace(/\$(\d+)/g, (_match, index) => String(nameOf((parameters as unknown[])[Number(index) - 1]))));
				await onUpdate();
				// No row matches when the stored key has been replaced since the read.
				return { records: [], raw: [], affected: 0 };
			}
			const records = [Object.fromEntries([...sql.matchAll(/"\w+"\."(\w+)" AS "(\w+)"/g)].map(([, column, name]) => [name, row[column]]))];
			return { records, raw: records, affected: 1 };
		});
		return runner;
	});
	const failures: unknown[][] = [];
	const cached: unknown[] = [];
	const read = createUserKeypairReader({
		manager: source.manager,
		redis: {
			get: async () => null,
			set: async (_key: string, value: string) => {
				cached.push(nameOf(JSON.parse(value).privateKey));
			},
		} as unknown as Redis,
		logger: { info() {}, error: (...entry: unknown[]) => {
			failures.push(entry);
		} },
	});
	return { read: async () => nameOf((await read('alice')).privateKeyPem), updates, failures, cached };
}

test('a read waits for the upgraded key to be saved, only over the key that was read', async () => {
	let release!: () => void;
	const f = await fixture(legacy.privateKey, () => new Promise(resolve => {
		release = resolve;
	}));
	const finished = vi.fn();
	const reading = f.read().finally(finished);
	await vi.waitFor(() => expect(f.updates).toHaveLength(1));
	await new Promise(resolve => setImmediate(resolve));
	expect(finished).not.toHaveBeenCalled();

	release();
	expect(await reading).toBe('upgraded');
	expect(f.updates).toEqual(['UPDATE "user_keypair" SET "privateKey" = upgraded WHERE ("userId" = alice AND "privateKey" = legacy)']);
	expect(f.cached).toEqual(['upgraded']);
	expect(f.failures).toEqual([]);
});

test('a failed save is logged once and the read still returns and caches the upgraded key', async () => {
	const error = Error('write failed');
	const f = await fixture(legacy.privateKey, async () => {
		throw error;
	});
	expect(await f.read()).toBe('upgraded');
	expect(f.cached).toEqual(['upgraded']);
	expect(f.failures).toEqual([['user-keypair.upgrade-failed', { userId: 'alice', error }]]);
});

test('a key already in the current form is not written', async () => {
	const f = await fixture(upgraded);
	expect(await f.read()).toBe('upgraded');
	expect(f.updates).toEqual([]);
});
