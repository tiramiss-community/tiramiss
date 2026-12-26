/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterEach, expect, test, vi } from 'vitest';
import { parseLoggingConfig } from '../../src/config/logging.js';
import { createLogger } from '../../src/platform/logger.js';
import { DiagnosticError } from '../../src/application/diagnostic-error.js';

afterEach(() => vi.useRealTimers());

test.each(['pretty', 'json'] as const)('retains explicit logging.format %s', format => {
	expect(parseLoggingConfig({ format })).toEqual({ format });
});

test.each(['xml', '', false, 4, [], {}])('rejects invalid logging.format %j without echoing it', format => {
	expect(() => parseLoggingConfig({ format })).toThrow(expect.objectContaining({ code: 'INVALID_CONFIG', details: { field: 'logging.format' } }));
});

test('null format follows the unspecified configuration', () => {
	expect(parseLoggingConfig({ format: null })).toEqual(parseLoggingConfig({}));
});

test.each(['debug', 'info', 'warn', 'error'] as const)('pretty output identifies %s, process and PID', level => {
	const lines: string[] = [];
	const logger = createLogger('worker.delivery', line => lines.push(line), { format: 'pretty' }, {});
	logger[level]('job.event', { jobId: '7' });
	const labels = { debug: 'VERB', info: 'INFO', warn: 'WARN', error: 'ERR ' };
	expect(lines).toEqual([`${labels[level]} ${process.pid}\t[worker.delivery]\tjob.event {"jobId":"7"}`]);
});

test.each(['json', 'pretty'] as const)('both %s and JSON default preserve redaction and reserved identities', format => {
	const lines: string[] = [];
	const logger = createLogger('http', line => lines.push(line), { format }, {});
	logger.error('request.failed', {
		password: 'hidden', nested: { authorization: 'hidden' },
		error: new Error('hidden'), diagnostic: new DiagnosticError('SAFE_CODE', { privateKey: 'hidden' }),
		process: 'forged', pid: -1, level: 'forged', event: 'forged', timestamp: 'forged',
	});
	expect(lines[0]).not.toContain('hidden');
	expect(lines[0]).not.toContain('forged');
	expect(lines[0]).toContain('[REDACTED]');
	expect(lines[0]).toContain('SAFE_CODE');
});

test('pretty output keeps events, roles and nested text on one physical line', () => {
	const lines: string[] = [];
	createLogger('http\nrole', line => lines.push(line), { format: 'pretty' }, {}).info('ready\r\nnext', { value: 'first\nsecond' });
	expect(lines).toHaveLength(1);
	expect(lines[0]).not.toMatch(/[\r\n\u001b]/);
	expect(lines[0]).toContain('ready\\r\\nnext');
});

test.each([undefined, '', '0', '1'])('pretty time display uses upstream env truthiness: %j', setting => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date('2026-12-03T03:04:05Z'));
	const lines: string[] = [];
	createLogger('http', line => lines.push(line), { format: 'pretty' }, { MK_WITH_LOG_TIME: setting }).info('ready');
	const now = new Date();
	const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(part => String(part).padStart(2, '0')).join(':');
	expect(lines[0]).toBe(`${setting ? `${time} ` : ''}INFO ${process.pid}\t[http]\tready`);
});

test('configure switches the output of an existing logger and resets to the JSON default', () => {
	const lines: string[] = [];
	const logger = createLogger('http', line => lines.push(line), {}, { MK_WITH_LOG_TIME: '1' });
	logger.info('before');
	logger.configure({ format: 'pretty', level: 'error' });
	logger.info('suppressed');
	logger.error('during');
	logger.configure({ format: 'json' });
	logger.info('after');
	logger.configure();
	logger.info('default');
	expect(JSON.parse(lines[0])).toMatchObject({ event: 'before' });
	expect(lines[1]).toMatch(/^\d\d:\d\d:\d\d ERR /);
	expect(JSON.parse(lines[2])).toMatchObject({ event: 'after', process: 'http', pid: process.pid });
	expect(JSON.parse(lines[3])).toMatchObject({ event: 'default' });
	expect(lines).toHaveLength(4);
});

test.each([{ NODE_ENV: 'test' }, { MK_QUIET: '1' }])('pretty honors quiet settings: %j', environment => {
	const sink = vi.fn();
	createLogger('worker', sink, { format: 'pretty' }, environment).error('hidden');
	expect(sink).not.toHaveBeenCalled();
});
