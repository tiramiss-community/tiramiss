/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { readFileSync } from 'node:fs';
import { Queue } from 'bullmq';
import { expect, test, vi } from 'vitest';
import { MiFollowing, MiMeta, MiNote, MiRelay, MiUser, MiUserKeypair, MiUserNotePining } from 'backend-upstream/entities';
import { baseQueueOptions } from '../../src/platform/job-queue/connection.js';
import { createDataSource } from '../../src/platform/database/data-source.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { generateRsaKeyPair } from '../../src/platform/key-pair.js';
import { createTestDatabase } from '../helpers/database.js';
import { verifyLdSignature } from '../helpers/ld-signature.js';
import { startInboxRecorder } from '../helpers/outbound-http-fakes.js';
import { configuration, freePort, launch } from '../helpers/process.js';
import { seedRoleHttp } from '../helpers/role-http.js';

const sourceObservations = JSON.parse(readFileSync(new URL('../../../../docs/superpowers/compatibility/user-pins/observations.json', import.meta.url), 'utf8')) as {
	context: unknown;
	cases: Record<string, { observation: { activities: { to: string; shared: boolean; content: Record<string, unknown> }[] } }>;
};

test('real worker delivers Add and Remove to followers and relays, retrying the same saved Add', async () => {
	const database = await createTestDatabase();
	const source = createDataSource(database.config.database);
	const inbox = await startInboxRecorder();
	database.config.http.port = await freePort();
	database.config.outboundHttp.allowedPrivateNetworks = ['127.0.0.1/32'];
	const queuePrefix = `${database.config.redisForJobQueue.prefix}-pins`;
	database.config.redisForJobQueue = { ...database.config.redisForJobQueue, prefix: queuePrefix, keyPrefix: `${queuePrefix}:` };
	const config = await configuration(database.config);
	const inspect = new Queue('deliver', baseQueueOptions(database.config.redisForJobQueue, 'deliver', 5000));
	let supervisor: ReturnType<typeof launch> | undefined;
	try {
		await migrateDatabase(database.config.database);
		await source.initialize();
		const { actors, codec } = await seedRoleHttp(source);
		const author = actors.ordinary;
		const newId = () => codec.newId(Date.now());
		const noteId = newId();
		const key = await generateRsaKeyPair();
		const users = source.getRepository(MiUser);
		const following = source.getRepository(MiFollowing);
		const host = new URL(inbox.origin).host;
		await source.getRepository(MiUserKeypair).insert({ userId: author.id, publicKey: key.publicKeyPem, privateKey: key.privateKeyPem });
		await source.getRepository(MiMeta).update('singleton', { federation: 'all' });
		await source.getRepository(MiNote).insert({ id: noteId, userId: author.id, text: 'home pin', visibility: 'home' });
		for (const name of ['one', 'two', 'individual']) {
			const id = newId();
			const individual = `${inbox.origin}/inbox/${name}`;
			const shared = name === 'individual' ? null : `${inbox.origin}/inbox/shared`;
			await users.insert({ id, username: name, usernameLower: name, host, inbox: individual, sharedInbox: shared, uri: `${inbox.origin}/users/${name}` });
			await following.insert({ id: newId(), followerId: id, followeeId: author.id, followerHost: host, followerInbox: individual, followerSharedInbox: shared });
		}
		for (const status of ['accepted', 'requesting', 'rejected'] as const) {
			await source.getRepository(MiRelay).insert({ id: newId(), status, inbox: `${inbox.origin}/inbox/${status}` });
		}
		inbox.respond('/inbox/shared', 503);
		supervisor = launch('built/entrypoints/supervisor.js', config.path);
		await supervisor.ready;
		const base = `http://127.0.0.1:${database.config.http.port}`;
		const change = (operation: 'pin' | 'unpin') => fetch(`${base}/api/i/${operation}`, {
			method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ i: author.token, noteId }),
		});
		const saved = source.getRepository(MiUserNotePining);
		const featured = () => fetch(`${base}/users/${author.id}/collections/featured`, { headers: { Accept: 'application/activity+json' } });
		const assertPins = async (count: number) => {
			expect(await saved.countBy({ userId: author.id })).toBe(count);
			const response = await featured();
			expect(response.status).toBe(200);
			expect(await response.json()).toMatchObject({ totalItems: count });
		};
		const url = database.config.url;
		const actor = `${url}/users/${author.id}`;
		const assertDeliveries = async (type: 'Add' | 'Remove') => {
			const expected = sourceObservations.cases[type === 'Add' ? 'add-home' : 'remove-home'].observation.activities;
			const deliveries = inbox.deliveries.filter(d => JSON.parse(d.body).type === type).slice(0, expected.length);
			expect(deliveries.map(d => d.path).sort()).toEqual(expected.map(d => d.to));
			const ids = new Set();
			for (const delivery of deliveries) {
				const { signature, to, ...activity } = JSON.parse(delivery.body);
				const { signature: expectedSignature, to: expectedTo, ...expectedActivity } = expected.find(d => d.to === delivery.path)!.content;
				expect(delivery.verify(key.publicKeyPem)).toEqual({ signature: true, digest: true });
				expect(delivery.keyId).toBe(`${actor}#main-key`);
				expect(activity.id).toMatch(/\/[a-f0-9-]{36}$/);
				expect(activity).toEqual({
					...expectedActivity,
					'@context': sourceObservations.context,
					id: activity.id, actor, object: `${url}/notes/${noteId}`, target: `${actor}/collections/featured`,
				});
				expect(to).toEqual(expectedTo);
				ids.add(activity.id);
				if (expectedSignature !== undefined) {
					expect(signature).toMatchObject({ type: 'RsaSignature2017', creator: `${actor}#main-key` });
					expect(await verifyLdSignature(JSON.parse(delivery.body), key.publicKeyPem)).toBe(true);
				} else {
					expect(signature).toBeUndefined();
				}
			}
			expect(ids.size).toBe(1);
		};

		const added = await change('pin');
		expect(added.status, await added.clone().text()).toBe(200);
		expect(await added.json()).toMatchObject({ id: author.id, pinnedNoteIds: [noteId], pinnedNotes: [{ id: noteId }] });
		await assertPins(1);
		await vi.waitFor(async () => {
			expect(await inspect.getJobCounts('delayed', 'completed', 'failed'), supervisor?.output()).toEqual({ delayed: 1, completed: 2, failed: 0 });
		}, { timeout: 10000 });
		await assertDeliveries('Add');
		const [job] = await inspect.getJobs(['delayed']);
		expect(job.attemptsMade).toBe(1);
		expect(job.opts).toMatchObject({ attempts: 12, backoff: { type: 'custom' } });
		expect(job.delay).toBeGreaterThanOrEqual(60000);
		expect(job.delay).toBeLessThanOrEqual(72000);
		const firstAttempt = inbox.deliveries.find(d => d.path === '/inbox/shared')!;
		expect(job.data.content).toBe(firstAttempt.body);
		inbox.respond('/inbox/shared', 202);

		const removed = await change('unpin');
		expect(removed.status, await removed.clone().text()).toBe(200);
		expect(await removed.json()).toEqual({ id: author.id, pinnedNoteIds: [], pinnedNotes: [] });
		await assertPins(0);
		await vi.waitFor(async () => {
			expect(await inspect.getJobCounts('completed')).toEqual({ completed: 5 });
		}, { timeout: 10000 });
		await assertDeliveries('Remove');

		await vi.waitFor(async () => {
			const retried = await inspect.getJob(job.id!);
			expect(retried?.attemptsMade).toBe(2);
			expect(await retried?.getState()).toBe('completed');
		}, { timeout: 85000, interval: 100 });
		const sharedAdds = inbox.deliveries.filter(d => d.path === '/inbox/shared' && JSON.parse(d.body).type === 'Add');
		expect(sharedAdds).toHaveLength(2);
		expect(sharedAdds[1].body).toBe(firstAttempt.body);
		expect(sharedAdds[1].headers.digest).toBe(firstAttempt.headers.digest);
		expect(sharedAdds[1].verify(key.publicKeyPem)).toEqual({ signature: true, digest: true });
		expect(inbox.deliveries).toHaveLength(7);
		await assertPins(0);
	} finally {
		if (supervisor) {
			supervisor.child.kill('SIGTERM');
			await supervisor.exit;
		}
		await inspect.obliterate({ force: true });
		await inspect.close();
		await config.close();
		await inbox.close();
		if (source.isInitialized) {
			await source.destroy();
		}
		await database.close();
	}
}, 120000);
