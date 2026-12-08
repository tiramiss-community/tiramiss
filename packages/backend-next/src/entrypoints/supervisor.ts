/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { writeFileSync } from 'node:fs';
import { loadConfig } from '../config/load-config.js';
import { runSupervisor } from '../processes/supervisor.js';
import { createLogger } from '../platform/logger.js';
import { logBootDiagnostics } from '../platform/boot-diagnostics.js';
import { flushLogOutput } from '../platform/log-output.js';
import { installProcessErrorHandlers } from '../platform/process-errors.js';
const logger = createLogger('supervisor');
const removeProcessErrorHandlers = installProcessErrorHandlers(logger);
let flushTimeoutMs = 30000;
try {
	const config = await loadConfig();
	flushTimeoutMs = config.processes.shutdownTimeoutMs;
	logger.configure(config.logging);
	logBootDiagnostics('supervisor', config.logging);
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
	await flushLogOutput(flushTimeoutMs);
	process.exitCode = 1;
}
removeProcessErrorHandlers();
if (process.connected) {
	process.disconnect?.();
}

// A failed flush can leave stdout with active writes, so exitCode alone cannot terminate this process.
if (process.exitCode !== 0) {
	process.exit(process.exitCode);
}
