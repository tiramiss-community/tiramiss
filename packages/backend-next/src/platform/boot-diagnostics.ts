/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import * as os from 'node:os';
import { createLogger } from './logger.js';
import type { LoggingConfig } from '../config/logging.js';

interface BootDiagnosticOptions {
	environment?: NodeJS.ProcessEnv;
	sink?: (line: string) => void;
	machine?: {
		hostname(): string;
		platform: string;
		arch: string;
		cpus(): readonly unknown[];
		totalmem(): number;
		freemem(): number;
		version: string;
	};
}

export function logBootDiagnostics(role: string, logging?: LoggingConfig, options: BootDiagnosticOptions = {}): void {
	const environment = options.environment ?? process.env;
	const machine = options.machine ?? { ...os, platform: process.platform, arch: process.arch, version: process.version };
	const logger = (domain: string) => createLogger(role, options.sink, logging, environment, `core.boot.${domain}`);
	const envLogger = logger('env');
	envLogger.info('boot.environment', { environment: environment.NODE_ENV ?? null });
	if (environment.NODE_ENV !== 'production') {
		envLogger.warn('boot.environment.not_production');
		envLogger.warn('boot.environment.production_warning');
	}

	const machineLogger = logger('machine');
	machineLogger.debug('boot.machine.hostname', {
		get hostname() {
			return machine.hostname();
		},
	});
	machineLogger.debug('boot.machine.platform', { platform: machine.platform, arch: machine.arch });
	machineLogger.debug('boot.machine.resources', {
		get cpuCores() {
			return machine.cpus().length;
		},
		get totalMemoryGiB() {
			return (machine.totalmem() / 1024 ** 3).toFixed(1);
		},
		get availableMemoryGiB() {
			return (machine.freemem() / 1024 ** 3).toFixed(1);
		},
	});
	logger('nodejs').info('boot.nodejs', { version: machine.version });
}
