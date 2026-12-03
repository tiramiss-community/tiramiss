/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterEach, expect, test, vi } from 'vitest';
import { createTestLogger as createLogger } from '../helpers/logger.js';
import { parseLoggingConfig } from '../../src/config/logging.js';
import { sourceLogThreshold } from '../helpers/log-thresholds-source.js';

afterEach(() => vi.unstubAllEnvs());
const levels = ['debug', 'info', 'warn', 'error'] as const;
const order = ['debug', 'info', 'warn', 'error', 'fatal', 'off'];
const configurations = [undefined, {}, null, false, 'json', 42, [], ...order.map(level => ({ level })),
	{ level: 'off', domains: { worker: 'warn', 'worker.delivery': 'debug', 'worker.delivery.child': 'off' } },
	{ level: 'debug', domains: null },
];
for (const nodeEnv of ['production', 'development', 'test']) {
	for (const [index, configuration] of configurations.entries()) {
		test.each(['worker', 'worker.delivery', 'worker.delivery.child', 'worker.deliveryOther', 'workerOther'])(`${nodeEnv} configuration ${index}: %s matches pinned threshold`, domain => {
			vi.stubEnv('NODE_ENV', nodeEnv);
			const expected = sourceLogThreshold(configuration, domain, nodeEnv);
			const lines: string[] = [];
			const logger = createLogger(domain, line => lines.push(line), parseLoggingConfig(configuration));
			for (const level of levels) {
				logger[level](level);
			}
			expect(lines.map(line => JSON.parse(line).level)).toEqual(levels.filter(level => order.indexOf(level) >= order.indexOf(expected)));
		});
	}
}

test.each([
	{ level: null }, { level: 'warning' }, { level: 1 }, { domains: [] }, { domains: 'worker' },
	{ domains: { '': 'info' } }, { domains: { ' worker': 'info' } }, { domains: { 'worker.': 'info' } },
	{ domains: { 'worker..child': 'info' } }, { domains: { worker: null } }, { domains: { worker: 1 } }, { domains: { worker: undefined } },
])('invalid settings match pinned rejection without leaking values: %j', configuration => {
	expect(() => sourceLogThreshold(configuration, 'worker')).toThrow();
	expect(() => parseLoggingConfig(configuration)).toThrow();
});

test('changing configuration affects the existing bootstrap logger and suppressed fields are not evaluated', () => {
	const lines: string[] = [];
	const logger = createLogger('worker', line => lines.push(line));
	logger.configure({ level: 'off' });
	const fields = { get message() {
		throw Error('must not read suppressed fields');
	} };
	expect(() => logger.error('hidden', fields)).not.toThrow();
	logger.configure({ level: 'debug' });
	logger.debug('visible');
	expect(lines.map(line => JSON.parse(line).event)).toEqual(['visible']);
});

test('configured thresholds snapshot caller settings, as the pinned manager does', () => {
	const configuration = { level: 'off' as 'off' | 'debug' };
	const lines: string[] = [];
	const logger = createLogger('worker', line => lines.push(line), configuration);
	configuration.level = 'debug';
	logger.error('hidden');
	expect(lines).toEqual([]);
});
