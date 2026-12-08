/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import cluster from 'node:cluster';
import { normalizeLogFields } from './log-values.js';
import { formatAccessLog, formatLog } from './log-format.js';
import type { AccessLogMetadata } from './log-format.js';
import type { LoggingConfig, LogLevelSetting } from '../config/logging.js';

export interface Logger {
	debug?(event: string, fields?: Record<string, unknown>): void;
	warn?(event: string, fields?: Record<string, unknown>): void;
	info(event: string, fields?: Record<string, unknown>): void;
	error(event: string, fields?: Record<string, unknown>, redact?: (key: string) => boolean): void;
	writeAccess?(record: AccessLogMetadata): void;
}

const levelOrder = { debug: 0, info: 1, warn: 2, error: 3, fatal: 4 };

export function createLogger(
	role: string,
	sink: (line: string) => void = (line) => {
		process.stdout.write(`${line}\n`);
	},
	configuration: LoggingConfig = {},
	environment: NodeJS.ProcessEnv = process.env,
	domain = role,
): Logger & Required<Pick<Logger, 'debug' | 'warn' | 'writeAccess'>> & { configure(config?: LoggingConfig): void } {
	const quiet = Boolean(environment.MK_QUIET) || environment.NODE_ENV === 'test';
	const verbose = Boolean(environment.MK_VERBOSE);
	let configuredLevel = configuration.level;
	let format = configuration.format ?? 'json';
	let accessStatusClasses = configuration.access?.statusClasses;
	let domains = Object.entries(configuration.domains ?? {}).sort((a, b) => b[0].length - a[0].length);
	const withLogTime = () => Boolean(environment.MK_WITH_LOG_TIME);
	const threshold = (): LogLevelSetting => {
		const minimum = domains.find(([domainName]) => domainName === domain || domain.startsWith(`${domainName}.`))?.[1]
			?? configuredLevel ?? (environment.NODE_ENV === 'production' ? 'info' : 'debug');
		return minimum === 'off' || !verbose ? minimum : 'debug';
	};
	const emit = (level: keyof typeof levelOrder, event: string, fields: Record<string, unknown> = {}, redact?: (key: string) => boolean) => {
		if (quiet) {
			return;
		}
		const minimum = threshold();
		if (minimum === 'off' || levelOrder[level] < levelOrder[minimum]) {
			return;
		}
		sink(
			formatLog({
				...normalizeLogFields(fields, redact),
				...(domain !== role ? { domain } : {}),
				timestamp: new Date().toISOString(),
				level,
				event,
				process: role,
				pid: process.pid,
			}, format, withLogTime()),
		);
	};
	return {
		configure(config = {}) {
			configuredLevel = config.level;
			format = config.format ?? 'json';
			accessStatusClasses = config.access?.statusClasses;
			domains = Object.entries(config.domains ?? {}).sort((a, b) => b[0].length - a[0].length);
		},
		debug: (event, fields) => {
			emit('debug', event, fields);
		},
		warn: (event, fields) => {
			emit('warn', event, fields);
		},
		info: (event, fields) => {
			emit('info', event, fields);
		},
		error: (event, fields, redact) => {
			emit('error', event, fields, redact);
		},
		writeAccess({ method, route, statusCode, durationMs, responseSizeBytes, errorType }) {
			if (quiet || !accessStatusClasses?.some(statusClass => statusClass === `${Math.floor(statusCode / 100)}xx`)) {
				return;
			}
			sink(formatAccessLog({
				type: 'access',
				timestamp: new Date().toISOString(),
				method,
				route,
				statusCode,
				durationMs,
				responseSizeBytes,
				...(errorType !== undefined ? { errorType } : {}),
				processId: process.pid,
				isPrimary: cluster.isPrimary,
				workerId: cluster.isPrimary ? null : (cluster.worker?.id ?? null),
			}, format, withLogTime()));
		},
	};
}
