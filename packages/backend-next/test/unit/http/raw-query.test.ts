/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { expect, test, vi } from 'vitest';
import { createActivityPubFollowCollectionsApi } from '../../../src/http/activitypub-follow-collections-api.js';
import { createActivityPubOutboxApi } from '../../../src/http/activitypub-outbox-api.js';
import { createApiEndpoints } from '../../../src/http/api-endpoint.js';
import { createUrlPreviewApi } from '../../../src/http/url-preview-api.js';

async function readApiInput(suffix: string) {
	const handle = vi.fn(async (_access: unknown, _input: unknown) => ({}));
	const app = createApiEndpoints({
		endpoints: [{ name: 'test/query', allowGet: true, access: {}, handle }],
		authenticate: async () => null,
		logger: { info() {}, error() {} },
	});
	const response = await app.request(`/api/test/query${suffix}`);
	return { status: response.status, input: handle.mock.calls[0]?.[1] };
}

async function readFollowers(suffix: string) {
	const readCollection = vi.fn(async (_id: string, _direction: string, _page: boolean, _cursor?: string) => ({ collection: {} }));
	const app = createActivityPubFollowCollectionsApi({
		federationEnabled: async () => true, readCollection: readCollection as never, logger: { error() {} },
	});
	const response = await app.request(`/users/alice/followers${suffix}`);
	return [response.status, ...readCollection.mock.calls[0]?.slice(2) ?? []];
}

async function readOutbox(suffix: string) {
	const readOutbox = vi.fn(async (_id: string, _page: boolean, _bounds: unknown) => ({}));
	const app = createActivityPubOutboxApi({
		federationEnabled: async () => true, readOutbox, readLocalActivityNote: async () => null, renderActivity: async () => ({}), logger: { error() {} },
	});
	const response = await app.request(`/users/alice/outbox${suffix}`);
	return [response.status, ...readOutbox.mock.calls[0]?.slice(1) ?? []];
}

async function readPreview(suffix: string) {
	const preview = vi.fn(async (_url: string, _lang?: string) => ({}));
	const response = await createUrlPreviewApi({ preview: preview as never }).request(`/url${suffix}`);
	return [response.status, ...preview.mock.calls[0] ?? []];
}

test.each<[string, Record<string, unknown>]>([
	['', {}], ['?', {}], ['?&&', {}],
	['?a=1&&b=2&', { a: '1', b: '2' }],
	['?a', { a: '' }], ['?a=', { a: '' }], ['?a&a=', { a: ['', ''] }],
	['?=x', { '': 'x' }], ['?=', { '': '' }],
	['?a=b=c', { a: 'b=c' }], ['?a=b?c', { a: 'b?c' }], ['?a;b=1', { 'a;b': '1' }],
	['?a=1&b=2&a=3&a=4', { a: ['1', '3', '4'], b: '2' }], ['?%61=1&a=2', { a: ['1', '2'] }],
	['?a[]=1&a[]=2&a[0]=3', { 'a[]': ['1', '2'], 'a[0]': '3' }],
	['?a+b=c+d%2B', { 'a b': 'c d+' }], ['?a=%E3%81%82', { a: 'あ' }],
	['?a=%&b=%ZZ&c=%41%ZZ+x&%ZZ=1', { a: '%', b: '%ZZ', c: '%41%ZZ x', '%ZZ': '1' }], ['?a=%C0%AF', { a: '%C0%AF' }],
])('API GET input of %s', async (suffix, expected) => {
	const { status, input } = await readApiInput(suffix);
	expect(status).toBe(200);
	expect(input).toEqual(expected);
});

test('API GET input keeps names of the object prototype as ordinary keys', async () => {
	const { input } = await readApiInput('?__proto__=a&__proto__=b&constructor=c&toString=d&hasOwnProperty=e');
	expect(Object.getPrototypeOf(input)).toBeNull();
	expect(Object.entries(input as object)).toEqual([['__proto__', ['a', 'b']], ['constructor', 'c'], ['toString', 'd'], ['hasOwnProperty', 'e']]);
});

test('API GET rejects a repeated token', async () => {
	expect(await readApiInput('?i=a&i=b')).toEqual({ status: 400, input: undefined });
});

test.each<[string, unknown[]]>([
	['', [200, false, undefined]], ['?', [200, false, undefined]], ['?&&', [200, false, undefined]],
	['?cursor', [200, false, '']], ['?cursor=', [200, false, '']], ['?cursor&cursor=', [400]], ['?cursor=a&cursor=b', [400]], ['?cursor=a&%63ursor=b', [400]],
	['?cursor[]=a', [200, false, undefined]], ['?cursor=a=b', [200, false, 'a=b']],
	['?cursor=a+b%2B', [200, false, 'a b+']], ['?cursor=%41%ZZ+x', [200, false, '%41%ZZ x']], ['?cursor=%C0%AF', [200, false, '%C0%AF']],
	['?page=true', [200, true, undefined]], ['?page', [200, false, undefined]], ['?page=true&page=true', [200, false, undefined]], ['?page[]=true', [200, false, undefined]],
	['?__proto__=a&constructor=b&toString=c&cursor=d', [200, false, 'd']],
])('follow collection query %s', async (suffix, expected) => {
	expect(await readFollowers(suffix)).toEqual(expected);
});

test.each<[string, unknown[]]>([
	['', [200, false, { sinceId: null, untilId: null }]], ['?', [200, false, { sinceId: null, untilId: null }]], ['?&&', [200, false, { sinceId: null, untilId: null }]],
	['?since_id', [200, false, { sinceId: '', untilId: null }]], ['?until_id=', [200, false, { sinceId: null, untilId: '' }]],
	['?since_id&until_id', [400]], ['?since_id=a&until_id=b', [400]], ['?since_id&since_id=', [400]], ['?until_id=a&until_id=b', [400]], ['?since_id=a&%73ince_id=b', [400]],
	['?since_id[]=a', [200, false, { sinceId: null, untilId: null }]], ['?until_id=a=b', [200, false, { sinceId: null, untilId: 'a=b' }]],
	['?since_id=a+b%2B', [200, false, { sinceId: 'a b+', untilId: null }]], ['?since_id=%41%ZZ+x', [200, false, { sinceId: '%41%ZZ x', untilId: null }]],
	['?until_id=%C0%AF', [200, false, { sinceId: null, untilId: '%C0%AF' }]],
	['?page=true', [200, true, { sinceId: null, untilId: null }]], ['?page', [200, false, { sinceId: null, untilId: null }]], ['?page=true&page=true', [200, false, { sinceId: null, untilId: null }]],
	['?__proto__=a&constructor=b&toString=c&since_id=d', [200, false, { sinceId: 'd', untilId: null }]],
])('outbox query %s', async (suffix, expected) => {
	expect(await readOutbox(suffix)).toEqual(expected);
});

test.each<[string, unknown[]]>([
	['', [400]], ['?', [400]], ['?&&', [400]], ['?lang=ja', [400]],
	['?url', [200, '', undefined]], ['?url=', [200, '', undefined]], ['?url&url=', [400]], ['?url=a&url=b', [400]], ['?url=a&%75rl=b', [400]],
	['?url=a&lang', [200, 'a', '']], ['?url=a&lang=ja&lang=en', [400]], ['?url=a&lang&lang', [400]],
	['?url[]=a', [400]], ['?url=a&lang[]=ja', [200, 'a', undefined]], ['?url=https://a.test/?b=c&lang=ja', [200, 'https://a.test/?b=c', 'ja']],
	['?url=a+b%2B', [200, 'a b+', undefined]], ['?url=%41%ZZ+x', [200, '%41%ZZ x', undefined]], ['?url=%C0%AF', [200, '%C0%AF', undefined]],
	['?__proto__=a&constructor=b&toString=c&url=d', [200, 'd', undefined]],
])('URL preview query %s', async (suffix, expected) => {
	expect(await readPreview(suffix)).toEqual(expected);
});
