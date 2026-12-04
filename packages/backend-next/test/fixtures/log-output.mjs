/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createLogger } from '../../built/platform/logger.js';
import { runChild } from '../../built/entrypoints/run-child.js';

const role = process.env.LOG_OUTPUT_ROLE;
if (role === 'supervisor') {
	process.stdout.write('x'.repeat(4 * 1024 * 1024));
	await import('../../built/entrypoints/supervisor.js');
} else {
	await runChild(role, async config => ({
		async stop() {
			const logger = createLogger(role, undefined, config.logging);
			for (let index = 0; index < 256; index++) {
				logger.info('shutdown.record', { index, text: 'x'.repeat(8192) });
			}
			logger.info('shutdown.complete');
		},
	}));
}
