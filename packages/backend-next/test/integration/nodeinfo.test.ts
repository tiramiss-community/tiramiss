/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterAll, beforeAll, expect, test } from 'vitest';
import { MiMeta, MiSystemAccount, MiUser, MiUserKeypair, MiUserProfile, MiUsedUsername } from 'backend-upstream/entities';
import { createNoteChartStore } from '../../src/platform/database/chart/store.js';
import { connectTestRuntime, startTestHttpApp, startTestRuntime } from '../helpers/runtime.js';
import { nodeInfoSource } from '../helpers/nodeinfo-source.js';
import type { RuntimeResources, TestRuntime } from '../helpers/runtime.js';

let runtime: TestRuntime;
let resources: RuntimeResources;
let base: string;
const meta = nodeInfoSource.observations[0].meta;

beforeAll(async () => {
	runtime = await startTestRuntime({
		beforeConnect: config => {
			config.url = 'https://local.test:8443';
		},
	});
	resources = runtime.resources;
	await resources.dataSource.getRepository(MiMeta).save({ id: 'singleton', ...meta, federation: 'all' });
	const chartStore = createNoteChartStore(resources.dataSource, resources.redis);
	await chartStore.save({ series: 'notes', group: null, now: Date.now(), diff: {}, absolute: { 'local.total': 42, 'remote.total': 999 } });
	await chartStore.save({ series: 'users', group: null, now: Date.now(), diff: {}, absolute: { 'local.total': 7, 'remote.total': 999 } });
	const http = await startTestHttpApp(runtime);
	base = http.url;
});
afterAll(async () => {
	await runtime?.close();
});

test('normal HTTP reads persisted hourly charts and fresh Meta, lazily creates proxy, and matches the pinned version sequence', async () => {
	expect(await resources.dataSource.getRepository(MiSystemAccount).countBy({ type: 'proxy' })).toBe(0);
	for (const observation of nodeInfoSource.observations.filter(o => o.scenario === '21-first')) {
		const response = await fetch(`${base}${observation.step.path}`, { method: observation.step.method ?? 'GET' });
		expect(response.status).toBe(observation.status);
		for (const [key, value] of Object.entries(observation.headers)) {
			if (response.status === 200 || key !== 'content-type') {
				expect(response.headers.get(key), key).toBe(value);
			}
		}
		if (observation.body !== null) {
			expect(await response.json()).toEqual(observation.body);
		} else if (observation.step.method === 'HEAD') {
			expect(await response.text()).toBe('');
		}
	}
	const proxy = await resources.dataSource.getRepository(MiSystemAccount).findOneByOrFail({ type: 'proxy' });
	expect((await resources.dataSource.getRepository(MiUser).findOneByOrFail({ id: proxy.userId })).username).toBe('system.proxy');
	expect(await resources.dataSource.getRepository(MiUserProfile).existsBy({ userId: proxy.userId })).toBe(true);
	expect(await resources.dataSource.getRepository(MiUserKeypair).existsBy({ userId: proxy.userId })).toBe(true);
	expect(await resources.dataSource.getRepository(MiUsedUsername).existsBy({ username: 'system.proxy' })).toBe(true);
});

test('discovery reflects federation none immediately while document generation still succeeds and retains source defaults', async () => {
	const observation = nodeInfoSource.observations.find(o => o.scenario === 'federation-none')!;
	await resources.dataSource.getRepository(MiMeta).save({ id: 'singleton', ...observation.meta, federation: 'none' });
	await resources.meta.fetch(true);
	const freshHttp = await startTestHttpApp(runtime);
	try {
		const url = freshHttp.url;
		for (const method of ['GET', 'HEAD', 'OPTIONS']) {
			const discovery = await fetch(`${url}/.well-known/nodeinfo`, { method });
			expect(discovery.status).toBe(method === 'OPTIONS' ? 204 : 403);
			expect(discovery.headers.get('access-control-allow-origin')).toBe('*');
			expect(await discovery.text()).toBe('');
		}
		const document = await fetch(`${url}/nodeinfo/2.1`);
		expect(document.status).toBe(200);
		expect(await document.json()).toEqual(observation.body);
	} finally {
		await freshHttp.close();
	}
});

test('2.0-first uses hub homepage for the shared cached 2.1 and discovers versions in source order', async () => {
	await resources.dataSource.getRepository(MiMeta).save({ id: 'singleton', ...meta, federation: 'all' });
	await resources.meta.fetch(true);
	const freshHttp = await startTestHttpApp(runtime);
	try {
		const url = freshHttp.url;
		const discovery = await fetch(`${url}/.well-known/nodeinfo`);
		expect(discovery.status).toBe(200);
		expect(discovery.headers.get('content-type')).toBe('application/json; charset=utf-8');
		expect(discovery.headers.get('cache-control')).toBeNull();
		expect(await discovery.json()).toEqual({ links: ['2.1', '2.0'].map(version => ({ rel: `http://nodeinfo.diaspora.software/ns/schema/${version}`, href: `https://local.test:8443/nodeinfo/${version}` })) });
		for (const observation of nodeInfoSource.observations.filter(o => o.scenario === '20-first-expiry').slice(0, 2)) {
			const response = await fetch(`${url}${observation.step.path}`);
			expect(await response.json()).toEqual(observation.body);
		}
	} finally {
		await freshHttp.close();
	}
});

for (const [table, stage] of [['__chart__notes', 'notes'], ['__chart__users', 'users'], ['meta', 'meta'], ['system_account', 'proxy']]) {
	test(`cold document returns uncached empty500 on persisted ${stage} read failure; warm document survives`, async () => {
		const cold = await connectTestRuntime(runtime.config);
		try {
			const coldHttp = await startTestHttpApp(cold);
			await resources.dataSource.query(`ALTER TABLE "${table}" RENAME TO "nodeinfo_fault"`);
			try {
				expect((await fetch(`${base}/nodeinfo/2.1`)).status).toBe(200);
				const response = await fetch(`${coldHttp.url}/nodeinfo/2.1`);
				expect(response.status).toBe(500);
				expect(response.headers.get('cache-control')).toBeNull();
				expect(response.headers.get('access-control-allow-origin')).toBeNull();
				expect(await response.text()).toBe('');
				if (stage === 'meta') {
					const discovery = await fetch(`${coldHttp.url}/.well-known/nodeinfo`);
					expect(discovery.status).toBe(500);
					expect(discovery.headers.get('access-control-allow-origin')).toBe('*');
					expect(await discovery.text()).toBe('');
				}
				const preflight = await fetch(`${coldHttp.url}/.well-known/nodeinfo`, { method: 'OPTIONS' });
				expect(preflight.status).toBe(204);
			} finally {
				await resources.dataSource.query(`ALTER TABLE "nodeinfo_fault" RENAME TO "${table}"`);
			}
			expect((await fetch(`${coldHttp.url}/nodeinfo/2.1`)).status).toBe(200);
		} finally {
			await cold.close();
		}
	});
}
