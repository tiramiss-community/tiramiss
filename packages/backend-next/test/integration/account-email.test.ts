/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { readFileSync } from 'node:fs';
import { MiMeta, MiUser, MiUserProfile } from 'backend-upstream/entities';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { createAccountEmail } from '../../src/composition/account-email.js';
import { drainHttpAppWork } from '../../src/composition/http-app-work.js';
import { createBackendHttpApp } from '../../src/composition/http-app.js';
import { connectResources } from '../../src/platform/connect-resources.js';
import { migrateDatabase } from '../../src/platform/database/migrate.js';
import { createLogger } from '../../src/platform/logger.js';
import { closeHttp, listenHttp } from '../../src/processes/http.js';
import { createTestDatabase } from '../helpers/database.js';
import {
	fakeSmtp, fakeValidator, fixtureCertificate, fixtureEmail, installFixtureDns,
	observeDelivery, validationRequest, validationSettings,
} from '../helpers/email-fakes.js';
import type { SmtpCase, ValidationCase } from '../helpers/email-fakes.js';

const directory = new URL('../../../../docs/superpowers/compatibility/account-email/', import.meta.url);
const corpus = JSON.parse(readFileSync(new URL('corpus.json', directory), 'utf8')) as {
	validation: ValidationCase[];
	smtp: SmtpCase[];
};
const observations = JSON.parse(readFileSync(new URL('observations.json', directory), 'utf8')) as {
	validation: { id: string; status: number; body: unknown; sent: unknown[]; requests: unknown[]; dns: string[] }[];
	smtp: ({ id: string; events: unknown[] } & Awaited<ReturnType<typeof observeDelivery>>)[];
};

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let runtime: Awaited<ReturnType<typeof connectResources>>;
let app: ReturnType<typeof createBackendHttpApp>;
let server: Awaited<ReturnType<typeof listenHttp>>;
let origin: string;
let fake: Awaited<ReturnType<typeof fakeValidator>>;
let certificate: ReturnType<typeof fixtureCertificate>;
let dns: ReturnType<typeof installFixtureDns>;
const requests: unknown[] = [];
const token = 'a'.repeat(16);
const profiles = [
	{ userId: 'verified', email: 'used@example.test', emailVerified: true },
	{ userId: 'unverified', email: 'unverified@example.test', emailVerified: false },
];

beforeAll(async () => {
	database = await createTestDatabase();
	await migrateDatabase(database.config.database);
	runtime = await connectResources(database.config, createLogger('account-email-test', () => {}));
	await runtime.dataSource.getRepository(MiUser).insert(profiles.map(({ userId }) => ({
		id: userId, username: userId, usernameLower: userId, token: userId === 'verified' ? token : null,
	})));
	await runtime.dataSource.getRepository(MiUserProfile).insert(profiles.map(profile => ({ ...profile })));
	await runtime.dataSource.getRepository(MiMeta).insert({ id: 'singleton' });
	fake = await fakeValidator();
	dns = installFixtureDns();
	certificate = fixtureCertificate();

	const send = runtime.outboundHttp.send;
	vi.spyOn(runtime.outboundHttp, 'send').mockImplementation((url, options, extra) => {
		requests.push(validationRequest(url, options?.method, options?.headers, options?.allowLocalAddress));
		const target = new URL(url);
		if (target.hostname === 'verifymail.io') {
			return send(fake.origin + target.pathname + target.search, { ...options, allowLocalAddress: true }, extra);
		}
		return send(url, options, extra);
	});
	app = createBackendHttpApp(runtime, database.config);
	server = await listenHttp(app, { port: 0 });
	origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(async () => {
	if (server) {
		await closeHttp(server);
	}
	if (app) {
		await drainHttpAppWork(app);
	}
	await fake?.close();
	certificate?.restore();
	dns?.restore();
	vi.restoreAllMocks();
	await runtime?.close();
	await database?.close();
});

async function updateSettings(settings: Partial<MiMeta>) {
	await runtime.dataSource.getRepository(MiMeta).update({ id: 'singleton' }, settings);
	await runtime.meta.fetch(true);
}

function checkEmail(input: ValidationCase['input'], bearer?: string) {
	return fetch(`${origin}/api/email-address/available`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
		body: JSON.stringify(input),
	});
}

test.each(corpus.validation)('normal HTTP and PostgreSQL reproduce upstream availability ($id)', async row => {
	const expected = observations.validation.find(({ id }) => id === row.id)!;
	await updateSettings(validationSettings(row, fake.origin));
	requests.length = 0;
	dns.domains.length = 0;
	fake.reset(row.response);

	const response = await checkEmail(row.input);
	expect(response.status).toBe(expected.status);
	expect(await response.json()).toEqual(expected.body);
	expect(requests).toEqual(expected.sent);
	expect(fake.requests).toEqual(expected.requests);
	expect(dns.domains).toEqual(expected.dns);

	const saved = await runtime.dataSource.getRepository(MiUserProfile).find({
		select: { userId: true, email: true, emailVerified: true },
		order: { userId: 'DESC' },
	});
	expect(saved.map(({ userId, email, emailVerified }) => ({ userId, email, emailVerified }))).toEqual(profiles);
});

test('available uses shared token authentication', async () => {
	await updateSettings({ enableActiveEmailValidation: false });
	const input = { emailAddress: 'used@example.test' };
	const authenticated = await checkEmail(input, token);
	expect(authenticated.status).toBe(200);
	await expect(authenticated.json()).resolves.toEqual({ available: false, reason: 'used' });
	const rejected = await checkEmail(input, 'x'.repeat(16));
	expect(rejected.status).toBe(401);
	expect(await rejected.json()).toMatchObject({ error: { code: 'AUTHENTICATION_FAILED' } });
});

test.each(corpus.smtp)('composed sender reproduces upstream SMTP and MIME behavior ($id)', async row => {
	const expected = observations.smtp.find(({ id }) => id === row.id)!;
	const smtp = await fakeSmtp(row, certificate);
	try {
		await updateSettings(smtp.settings);
		const email = createAccountEmail(runtime, { ...database.config, proxySmtp: smtp.proxyUrl });
		const result = await observeDelivery(() => email.sendEmail(fixtureEmail.to, fixtureEmail.subject, fixtureEmail.html, fixtureEmail.text));
		expect({ id: row.id, ...result, events: smtp.events }).toEqual(expected);
	} finally {
		await smtp.close();
	}
});
