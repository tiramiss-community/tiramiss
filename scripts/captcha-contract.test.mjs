/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const directory = new URL('../docs/superpowers/compatibility/captcha/', import.meta.url);
const corpusBytes = readFileSync(new URL('corpus.json', directory));
const corpus = JSON.parse(corpusBytes);
const observations = JSON.parse(readFileSync(new URL('observations.json', directory)));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const find = suffix => {
	const observation = observations.cases.find(item => item.id === `captcha-${suffix}`);
	assert(observation, `missing observation ${suffix}`);
	return observation;
};
const calls = item => item.events.filter(event => event.call).map(event => event.call);
const providerRequests = item => item.events.filter(event => event.provider);
const providers = item => providerRequests(item).map(event => event.provider);

test('Captcha comparison binds each input and the pinned probe', () => {
	assert.equal(observations.upstreamRevision, '8e07cf085adf7009583d234a208e30436f020e26');
	assert.equal(observations.upstreamRevision, corpus.upstreamRevision);
	assert.equal(observations.corpusSha256, sha(corpusBytes));
	assert.equal(observations.probeSha256, sha(readFileSync(new URL('source-probe.mjs', directory))));
	const ids = corpus.cases.map(item => item.id);
	assert.equal(new Set(ids).size, ids.length);
	assert.deepEqual(observations.cases.map(item => item.id), ids);
});

test('Captcha provider fixtures distinguish wire formats and validation failures', () => {
	const success = find('signin-flow-all-enabled');
	const requests = success.events.filter(event => event.url);
	assert.deepEqual(requests.map(event => event.url), [
		'https://hcaptcha.com/siteverify', 'https://mcaptcha.example/api/v1/pow/siteverify',
		'https://www.recaptcha.net/recaptcha/api/siteverify', 'https://challenges.cloudflare.com/turnstile/v0/siteverify',
	]);
	assert(requests.every(event => event.throwErrorWhenResponseNotOk === false));
	for (const request of providerRequests(success)) {
		assert.equal(request.method, 'POST');
		if (request.provider === 'mcaptcha') {
			assert.equal(request.contentType, 'application/json');
			assert.deepEqual(JSON.parse(request.body), { key: 'fake-site', secret: 'fake + & secret', token: 'fake + & mcaptcha' });
		} else {
			assert.equal(request.contentType, 'application/x-www-form-urlencoded');
			assert.equal(request.body, `secret=fake+%2B+%26+secret&response=fake+%2B+%26+${request.provider}`);
		}
	}
	for (const provider of ['hcaptcha', 'mcaptcha', 'recaptcha', 'turnstile']) {
		for (const variant of ['missing', 'null']) {
			const item = find(`verify-${provider}-${variant}`);
			assert.equal(item.result.error.code, 'noResponseProvided');
			assert.deepEqual(item.events, []);
		}
		const empty = find(`verify-${provider}-empty-rejected`);
		assert.equal(empty.result.error.code, 'verificationFailed');
		assert.deepEqual(providers(empty), [provider]);
		assert.equal(find(`verify-${provider}-status-503`).result.error.code, 'requestFailed');
	}
	assert.equal(find('verify-hcaptcha-status-201').result.success, true);
	assert.equal(find('verify-mcaptcha-status-201').result.error.code, 'requestFailed');
	assert.equal(find('verify-mcaptcha-malformed').result.error.name, 'SyntaxError');
	assert.equal(find('verify-mcaptcha-disconnect').result.error.name, 'TypeError');
	assert.equal(find('verify-recaptcha-malformed').result.error.code, 'requestFailed');
	assert.deepEqual(find('verify-testcaptcha-ok').events, []);
});

test('Signin and signup comparison records provider order, failure and environment branches', () => {
	const ordered = ['hcaptcha', 'mcaptcha', 'recaptcha', 'turnstile'];
	const failures = [
		['missing-hcaptcha', 0, 'noResponseProvided'], ['mcaptcha-rejected', 2, 'verificationFailed'],
		['recaptcha-disconnect', 3, 'requestFailed'], ['turnstile-unavailable', 4, 'requestFailed'],
		['testcaptcha-rejected', 4, 'verificationFailed'],
	];
	for (const [operation, successCall] of [['signin-flow', 'signin'], ['signup', 'signup']]) {
		const success = find(`${operation}-all-enabled`);
		assert.equal(success.result.status, 200);
		assert.deepEqual(providers(success), ordered);
		assert.deepEqual(success.events.at(-1).call, successCall);
		for (const [suffix, requests, code] of failures) {
			const item = find(`${operation}-${suffix}`);
			assert.equal(item.result.status, 400);
			assert.deepEqual(providers(item), ordered.slice(0, requests));
			assert.equal(item.events.at(-1).error.cause.code, code);
			assert.deepEqual(calls(item), []);
			assert(!item.events.some(event => event.history));
		}
		for (const suffix of ['test-environment', 'no-providers', 'incomplete-provider-settings']) {
			const item = find(`${operation}-${suffix}`);
			assert.equal(item.result.status, 200);
			assert.deepEqual(providers(item), []);
			assert.deepEqual(calls(item), [successCall]);
		}
	}
	assert.deepEqual(find('signin-flow-username-stage').result.body, { finished: false, next: 'captcha' });
	assert.deepEqual(find('signin-flow-two-factor-stage').result.body, { finished: false, next: 'totp' });
	const wrong = find('signin-flow-wrong-password-valid-captcha');
	assert.equal(wrong.result.status, 403);
	assert.deepEqual(wrong.events.at(-1).history, { userId: 'fixture-user', success: false });
	const missing = find('signin-flow-wrong-password-missing-captcha');
	assert.equal(missing.result.status, 400);
	assert.equal(missing.result.body.message, 'CaptchaError: hcaptcha-failed: no response provided');
	const missingWithValidPassword = find('signin-flow-missing-hcaptcha');
	assert.deepEqual(missing.result, missingWithValidPassword.result);
	assert.deepEqual(missing.events, missingWithValidPassword.events);
	assert.deepEqual(calls(missing), []);
	assert(!missing.events.some(event => Object.hasOwn(event, 'history')));
});

test('Settings observations distinguish read precedence and verified Turnstile update', () => {
	const settings = observations.cases.filter(item => item.id.startsWith('captcha-get-'));
	assert.deepEqual(settings.map(item => item.result.provider), ['none', 'hcaptcha', 'mcaptcha', 'recaptcha', 'turnstile', 'testcaptcha']);
	const saved = find('save-turnstile-ok');
	assert.equal(saved.result.success, true);
	assert.equal(saved.events.at(-2).provider, 'turnstile');
	assert.deepEqual(saved.events.at(-1).updateMeta, {
		enableHcaptcha: false, enableMcaptcha: false, enableRecaptcha: false, enableTurnstile: true, enableTestcaptcha: false,
		turnstileSiteKey: 'fake-site', turnstileSecretKey: 'fake + & secret',
	});
	assert(!Object.hasOwn(find('save-turnstile-omit-sitekey').events.at(-1).updateMeta, 'turnstileSiteKey'));
	assert(!find('save-turnstile-rejected').events.some(event => event.updateMeta));
	assert.equal(find('save-none').events[0].updateMeta.enableTurnstile, false);
});
