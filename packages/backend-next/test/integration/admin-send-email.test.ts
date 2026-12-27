/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { readFileSync } from 'node:fs';
import { MiAccessToken, MiMeta } from 'backend-upstream/entities';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { startTestHttpApp, startTestRuntime } from '../helpers/runtime.js';
import { fakeSmtp, fixtureCertificate } from '../helpers/email-fakes.js';
import { seedRoleHttp } from '../helpers/role-http.js';
import type { SmtpCase } from '../helpers/email-fakes.js';
import type { RuntimeResources, TestHttpApp, TestRuntime } from '../helpers/runtime.js';

const directory = new URL('../../../../docs/superpowers/compatibility/admin-send-email/', import.meta.url);
const corpus = JSON.parse(readFileSync(new URL('corpus.json', directory), 'utf8')) as (SmtpCase & {
	actor: string | null;
	input: Record<string, unknown> | null;
	method?: 'GET';
	bearer?: boolean;
})[];
const { observations } = JSON.parse(readFileSync(new URL('observations.json', directory), 'utf8')) as {
	observations: { id: string; status: number; authenticate: string | null; cacheControl: string | null; body: unknown; smtp: unknown[] }[];
};

let runtime: TestRuntime;
let resources: RuntimeResources;
let http: TestHttpApp;
let url: string;
let seed: Awaited<ReturnType<typeof seedRoleHttp>>;
let certificate: ReturnType<typeof fixtureCertificate>;
const mailToken = 'mail-scope-fixture-token';

beforeAll(async () => {
	runtime = await startTestRuntime();
	resources = runtime.resources;
	seed = await seedRoleHttp(resources.dataSource);
	await resources.dataSource.getRepository(MiAccessToken).insert({
		id: seed.codec.newId(),
		userId: seed.actors.moderator.id,
		token: mailToken,
		hash: mailToken,
		permission: ['write:admin:send-email'],
	});
	// The legacy app's stored token permission differs from its app permission.
	await resources.dataSource.getRepository(MiAccessToken).update({ hash: seed.actors.appRead.token.toLowerCase() }, {
		permission: ['write:admin:send-email'],
	});
	certificate = fixtureCertificate();
	http = await startTestHttpApp(runtime);
	url = `${http.url}/api/admin/send-email`;
});

afterAll(async () => {
	const errors: unknown[] = [];
	const cleanup = [
		() => http?.close(),
		() => certificate?.restore(),
		() => runtime?.close(),
	];
	for (const release of cleanup) {
		try {
			await release();
		} catch (error) {
			errors.push(error);
		}
	}
	if (errors.length > 0) {
		throw new AggregateError(errors, 'Admin email test cleanup failed');
	}
});

test.each(corpus)('normal HTTP and SMTP match fixed upstream ($id)', async row => {
	const expected = observations.find(({ id }) => id === row.id)!;
	const smtp = await fakeSmtp(row, certificate);
	try {
		await resources.dataSource.getRepository(MiMeta).update({ id: 'singleton' }, smtp.settings);
		await resources.meta.fetch(true);
		const token = row.actor === null ? null : row.actor === 'mailScope' ? mailToken : seed.actors[row.actor].token;
		const response = await fetch(url, {
			method: row.method ?? 'POST',
			headers: {
				...(row.input === null ? {} : { 'Content-Type': 'application/json' }),
				...(row.bearer ? { Authorization: `Bearer ${token}` } : {}),
			},
			body: row.input === null ? undefined : JSON.stringify({ ...row.input, ...(row.bearer ? {} : { i: token }) }),
		});
		const raw = await response.text();
		const body = raw === '' ? null : JSON.parse(raw);
		const diagnostic = body?.error?.info?.e;
		if (diagnostic) {
			expect(diagnostic.id).toMatch(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
			diagnostic.id = '<uuid>';
		}

		expect({
			id: row.id, status: response.status, authenticate: response.headers.get('www-authenticate'),
			cacheControl: response.headers.get('cache-control'), body, smtp: smtp.events,
		}).toEqual(expected);

		if (row.rejectRecipient) {
			expect(smtp.events.filter(event => typeof event === 'object' && event !== null && 'connection' in event)).toHaveLength(1);
		}
	} finally {
		await smtp.close();
	}
});
