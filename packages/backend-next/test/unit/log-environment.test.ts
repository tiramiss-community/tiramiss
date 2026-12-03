/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { createLogger } from '../../src/platform/logger.js';
import { sourceLogLevels } from '../helpers/log-environment-source.js';
import type { LoggingConfig } from '../../src/config/logging.js';

const configurations: LoggingConfig[] = [{}, ...(['debug', 'info', 'warn', 'error', 'fatal', 'off'] as const).map(level => ({ level })),
	{ level: 'off', domains: { worker: 'error', 'worker.deliver': 'off' } },
	{ level: 'error', domains: { worker: 'off', 'worker.deliver': 'warn' } },
];
for (const nodeEnv of [undefined, 'production', 'development', 'test']) {
	for (const flags of [{}, { MK_VERBOSE: '' }, { MK_VERBOSE: '1' }, { MK_VERBOSE: '0' }, { MK_QUIET: '' }, { MK_QUIET: 'false' }, { MK_QUIET: '1', MK_VERBOSE: '1' }]) {
		test.each(configurations)(`NODE_ENV=${nodeEnv}, flags=${JSON.stringify(flags)} matches pinned env.ts + LogManager.write: %j`, configuration => {
			const env = { NODE_ENV: nodeEnv, ...flags };
			for (const domain of ['worker', 'worker.deliver', 'workerOther']) {
				const lines: string[] = [];
				const logger = createLogger(domain, line => lines.push(JSON.parse(line).level), configuration, env);
				for (const level of ['debug', 'info', 'warn', 'error'] as const) {
					logger[level](level);
				}
				expect(lines).toEqual(sourceLogLevels(configuration, domain, env));
			}
		});
	}
}

test('quiet skips field normalization even with verbose and after reconfiguration', () => {
	const logger = createLogger('worker', () => {
		throw Error('must not write');
	}, {}, { MK_QUIET: '1', MK_VERBOSE: '1' });
	logger.configure({ level: 'debug' });
	expect(() => logger.error('hidden', { get value() {
		throw Error('must not read');
	} })).not.toThrow();
});
