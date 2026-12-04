/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { writeFileSync } from 'node:fs';
import { loadConfig } from '../config/load-config.js';
import { runSupervisor } from '../processes/supervisor.js';
import { createLogger } from '../platform/logger.js';
const logger = createLogger('supervisor');
try {
	const config = await loadConfig();
	logger.configure(config.logging);
	if (config.pidFile) {
		writeFileSync(config.pidFile, process.pid.toString());
	}

	process.exitCode = await runSupervisor(config, {
		logger,
		onReady(children) {
			if (process.send) {
				process.send({ type: 'ready', role: 'supervisor', children });
			}
		},
	});
} catch (error) {
	logger.error('startup.failed', { error });
	process.exitCode = 1;
}
if (process.connected) {
	process.disconnect?.();
}
