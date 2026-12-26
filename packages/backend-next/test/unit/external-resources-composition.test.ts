/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { Hono } from 'hono';
import { createHash } from 'node:crypto';
import { beforeEach, expect, test, vi } from 'vitest';
import { createExternalResourcesHttp } from '../../src/composition/external-resources-http.js';
import { testConfig } from '../helpers/database.js';
import observations from '../../../../docs/superpowers/compatibility/external-resources/observations.json' with { type: 'json' };
import type { RuntimeResources } from '../../src/composition/create-runtime.js';
const mocks = vi.hoisted(() => ({ consume: vi.fn(), facts: vi.fn() }));
vi.mock(import('../../src/platform/api-rate-limit.js'), async importOriginal => ({ ...await importOriginal(), createApiRateLimiter: () => mocks.consume }));
vi.mock(import('../../src/platform/database/role-authorization-facts.js'), () => ({ readRoleAuthorizationFacts: mocks.facts }));
vi.mock(import('../../src/platform/database/authenticate.js'), () => ({ createTokenAuthenticator: () => async token => token ? { credential: { userId: 'user', native: true }, isSuspended: false } : null }));
beforeEach(() => {
	mocks.consume.mockReset().mockResolvedValue(null);
	mocks.facts.mockReset().mockResolvedValue({ user: { userId: 'user', isSuspended: false }, instance: { rootUserId: null, basePolicies: { rateLimitFactor: 2 } }, roles: [], assignments: [] });
});

function fixture(enableIpRateLimit = true) {
	const send = vi.fn(async () => ({ finalUrl: 'https://example.test/feed', text: async () => '<rss version="2.0"><channel><title>Composed feed</title></channel></rss>' }));
	const getJson = vi.fn(async () => ({ type: 'text', data: 'value' }));
	const resources = { dataSource: { manager: {} }, redis: {}, logger: { error: vi.fn() }, outboundHttp: { send, getJson } } as unknown as RuntimeResources;
	const app = new Hono().use('*', async (context, next) => {
		context.set('getApiClientIp', () => '203.0.113.1'); await next();
	}).route('/', createExternalResourcesHttp(resources, { ...testConfig(), enableIpRateLimit }));
	const request = (operation: string, token?: string) => app.request(`/api/${operation}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...(token ? { i: token } : {}), url: 'https://example.test/feed', hash: createHash('sha512').update('value').digest('hex') }) });
	return { app, request, send, getJson };
}

test('uses per-user role rate factors and separate source windows for both APIs', async () => {
	const { request } = fixture();
	expect((await request('fetch-rss', 'native')).status).toBe(200);
	expect(mocks.consume).toHaveBeenLastCalledWith({ key: 'fetch-rss', duration: 60000, max: 300 }, 'user', 2);
	expect((await request('fetch-external-resources', 'native')).status).toBe(200);
	expect(mocks.consume).toHaveBeenLastCalledWith({ key: 'fetch-external-resources', duration: 3600000, max: 50 }, 'user', 2);
});
test('charges anonymous IP quota and respects enableIpRateLimit', async () => {
	const { app } = fixture();
	await app.request('/api/fetch-rss?url=https%3A%2F%2Fexample.test%2Ffeed', { headers: { 'x-forwarded-for': '203.0.113.1' } });
	expect(mocks.consume).toHaveBeenCalledWith({ key: 'fetch-rss', duration: 60000, max: 300 }, expect.stringMatching(/^ip-/), 1);
	mocks.consume.mockClear();
	const disabled = fixture(false);
	await disabled.request('fetch-rss');
	expect(mocks.consume).not.toHaveBeenCalled();
});
test('returns rate-limit metadata before any outbound HTTP and permits retry', async () => {
	const { request, send, getJson } = fixture();
	mocks.consume.mockResolvedValueOnce({ resetMs: Date.now() + 30000 });
	const limited = await request('fetch-rss', 'native');
	expect(limited.status).toBe(429);
	expect(limited.headers.get('retry-after')).toBeTruthy();
	expect(await limited.json()).toMatchObject({ error: { code: 'RATE_LIMIT_EXCEEDED' } });
	expect(send).not.toHaveBeenCalled();
	expect(getJson).not.toHaveBeenCalled();
	expect((await request('fetch-rss', 'native')).status).toBe(200);
});

test('secure native quota precedes suspension with one role-facts read', async () => {
	const { request, getJson } = fixture();
	mocks.facts.mockResolvedValue({ user: { userId: 'user', isSuspended: true }, instance: { rootUserId: null, basePolicies: { rateLimitFactor: 2 } }, roles: [], assignments: [] });
	mocks.consume.mockResolvedValueOnce({ resetMs: Date.now() + 30000 });
	const limited = await request('fetch-external-resources', 'native');
	expect(limited.status).toBe(429);
	expect(await limited.json()).toMatchObject({ error: { code: 'RATE_LIMIT_EXCEEDED' } });
	expect({ id: 'native-suspended-exhausted', error: 'RATE_LIMIT_EXCEEDED', policyReads: mocks.facts.mock.calls.length, quotaCharges: mocks.consume.mock.calls.length }).toEqual(observations.accessOrder.find(item => item.id === 'native-suspended-exhausted'));
	expect(mocks.facts).toHaveBeenCalledTimes(1);
	expect(mocks.consume).toHaveBeenCalledTimes(1);
	mocks.facts.mockClear();
	mocks.consume.mockClear();
	const suspended = await request('fetch-external-resources', 'native');
	expect(suspended.status).toBe(403);
	expect(await suspended.json()).toMatchObject({ error: { code: 'YOUR_ACCOUNT_SUSPENDED' } });
	expect(mocks.facts).toHaveBeenCalledTimes(1);
	expect({ id: 'native-suspended-available', error: 'YOUR_ACCOUNT_SUSPENDED', policyReads: mocks.facts.mock.calls.length, quotaCharges: mocks.consume.mock.calls.length }).toEqual(observations.accessOrder.find(item => item.id === 'native-suspended-available'));
	expect(getJson).not.toHaveBeenCalled();
});

test('secure guest denial precedes policy and quota work as in pinned source', async () => {
	const { request, getJson } = fixture();
	const result = await request('fetch-external-resources');
	expect(await result.json()).toMatchObject({ error: { code: 'ACCESS_DENIED' } });
	expect({ id: 'guest-secure', error: 'ACCESS_DENIED', policyReads: mocks.facts.mock.calls.length, quotaCharges: mocks.consume.mock.calls.length }).toEqual(observations.accessOrder.find(item => item.id === 'guest-secure'));
	expect(getJson).not.toHaveBeenCalled();
});
