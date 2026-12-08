/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { EventEmitter } from 'node:events';
import { expect, test, vi } from 'vitest';
import { installProcessErrorHandlers } from '../../src/platform/process-errors.js';
import { createLogger } from '../../src/platform/logger.js';

test('records rejection and exception using the common sanitizer and removes only its own listeners', () => {
	const events = new EventEmitter();
	const other = vi.fn();
	events.on('uncaughtException', other);
	const lines: string[] = [];
	const logger = createLogger('worker', line => lines.push(line), {}, {});
	const dispose = installProcessErrorHandlers(logger, events, {});
	events.emit('unhandledRejection', { password: 'secret', reason: 'failure' });
	events.emit('uncaughtException', new Error('secret'));
	expect(lines.map(line => JSON.parse(line))).toMatchObject([
		{ event: 'process.unhandled_rejection', process: 'worker', error: { password: '[REDACTED]', reason: 'failure' } },
		{ event: 'process.uncaught_exception', process: 'worker', error: { name: 'Error' } },
	]);
	expect(lines.join()).not.toContain('secret');
	dispose();
	expect(events.listenerCount('unhandledRejection')).toBe(0);
	expect(events.listeners('uncaughtException')).toEqual([other]);
});

test.each([{ MK_QUIET: '1' }, { NODE_ENV: 'test' }])('quiet does not register rejection listener, but retains exception listener: %j', environment => {
	const events = new EventEmitter();
	const logger = { info: vi.fn(), error: vi.fn() };
	const dispose = installProcessErrorHandlers(logger, events, environment);
	expect(events.listenerCount('unhandledRejection')).toBe(0);
	expect(events.listenerCount('uncaughtException')).toBe(1);
	dispose();
});

test('logger failure never escapes either process handler', () => {
	const events = new EventEmitter();
	const dispose = installProcessErrorHandlers({ info() {}, error() {
		throw new Error('sink failed');
	} }, events, {});
	expect(() => events.emit('unhandledRejection', 42)).not.toThrow();
	expect(() => events.emit('uncaughtException', new Error('failed'))).not.toThrow();
	dispose();
});

test('handler registration and observations match the fixed upstream method with logger doubles', async () => {
	const { readFileSync } = await import('node:fs');
	const observation = JSON.parse(readFileSync(new URL('../../../../docs/superpowers/compatibility/process-diagnostics/source-observations.json', import.meta.url), 'utf8'));
	for (const scenario of observation.cases) {
		const events = new EventEmitter();
		const writes: object[] = [];
		const reason = { reason: 'failed' };
		const dispose = installProcessErrorHandlers({ info() {}, error(event, fields) {
			writes.push({ level: 'error', event, originalError: fields?.error === reason });
			if (scenario.loggerThrows) {
				throw new Error('sink');
			}
		} }, events, scenario.quiet ? { MK_QUIET: '1' } : {});
		expect(events.listenerCount('unhandledRejection')).toBe(scenario.rejectionListeners);
		expect(events.listenerCount('uncaughtException')).toBe(scenario.exceptionListeners);
		for (const event of ['unhandledRejection', 'uncaughtException']) {
			events.emit(event, reason);
		}
		expect(writes).toEqual(scenario.writes);
		dispose();
	}
});

test('arbitrary structured process values apply the fixed upstream field rules before reading values', () => {
	const events = new EventEmitter();
	const lines: string[] = [];
	const logger = createLogger('http', line => lines.push(line), {}, {});
	const dispose = installProcessErrorHandlers(logger, events, {});
	const read = vi.fn(() => 'placeholder-value');
	const details = Object.fromEntries(['cookie', 'API-Key', 'i', 'credential', 'captcha', 'private_key', 'hcaptcha.response'].map(key => [key, 'placeholder-value']));
	Object.defineProperty(details, 'set_cookie', { enumerable: true, get: read });
	for (const event of ['unhandledRejection', 'uncaughtException']) {
		events.emit(event, { nested: [details], id: 'visible-id' });
	}
	expect(read).not.toHaveBeenCalled();
	for (const line of lines) {
		expect(line).not.toContain('placeholder-value');
		expect(JSON.parse(line).error).toEqual({ nested: [Object.fromEntries(Object.keys(details).map(key => [key, '[REDACTED]']))], id: 'visible-id' });
	}
	dispose();
});

test('process values honor all fixed upstream default key variants', async () => {
	const { readFileSync } = await import('node:fs');
	const observation = JSON.parse(readFileSync(new URL('../../../../docs/superpowers/compatibility/process-diagnostics/source-observations.json', import.meta.url), 'utf8'));
	for (const { key, redacted } of observation.redaction) {
		const events = new EventEmitter();
		const lines: string[] = [];
		const logger = createLogger('worker', line => lines.push(line), {}, {});
		const dispose = installProcessErrorHandlers(logger, events, {});
		events.emit('unhandledRejection', { nested: { [key]: 'placeholder-value' } });
		expect(JSON.parse(lines[0]).error.nested[key], key).toBe(redacted ? '[REDACTED]' : 'placeholder-value');
		dispose();
	}
});
