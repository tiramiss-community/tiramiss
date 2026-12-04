/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import type { LoggingConfig, LogLevelSetting } from '../config/logging.js';
import { DiagnosticError } from './diagnostic-error.js';
import { formatLog } from './log-format.js';

export interface Logger {
	debug?(event: string, fields?: Record<string, unknown>): void;
	warn?(event: string, fields?: Record<string, unknown>): void;
	info(event: string, fields?: Record<string, unknown>): void;
	error(event: string, fields?: Record<string, unknown>): void;
}

function sanitize(value: unknown): unknown {
	// 外部ライブラリの message / stack には接続情報が入り得るため、そのまま出力しない。
	// 診断に必要な値は、発生箇所で安全な項目を選んだ DiagnosticError に限って残す。
	if (value instanceof DiagnosticError) {
		return { name: value.name, code: value.code, details: sanitize(value.details) };
	}
	if (value instanceof Error) {
		return { name: value.name, code: 'code' in value ? value.code : undefined };
	}
	if (Array.isArray(value)) {
		return value.map(sanitize);
	}
	if (value && typeof value === 'object') {
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [
				key,
				/pass|token|secret|authorization|config|privateKey/i.test(key) ? '[REDACTED]' : sanitize(item),
			]),
		);
	}
	return value;
}

const levelOrder = { debug: 0, info: 1, warn: 2, error: 3, fatal: 4 };

export function createLogger(
	role: string,
	sink: (line: string) => void = (line) => {
		process.stdout.write(`${line}\n`);
	},
	configuration: LoggingConfig = {},
	environment: NodeJS.ProcessEnv = process.env,
): Logger & Required<Pick<Logger, 'debug' | 'warn'>> & { configure(config?: LoggingConfig): void } {
	const quiet = Boolean(environment.MK_QUIET) || environment.NODE_ENV === 'test';
	const verbose = Boolean(environment.MK_VERBOSE);
	let configuredLevel = configuration.level;
	let format = configuration.format ?? 'json';
	let domains = Object.entries(configuration.domains ?? {}).sort((a, b) => b[0].length - a[0].length);
	const threshold = (): LogLevelSetting => {
		const minimum = domains.find(([domain]) => role === domain || role.startsWith(`${domain}.`))?.[1]
			?? configuredLevel ?? (environment.NODE_ENV === 'production' ? 'info' : 'debug');
		return minimum === 'off' || !verbose ? minimum : 'debug';
	};
	const emit = (level: keyof typeof levelOrder, event: string, fields: Record<string, unknown> = {}) => {
		if (quiet) {
			return;
		}
		const minimum = threshold();
		if (minimum === 'off' || levelOrder[level] < levelOrder[minimum]) {
			return;
		}
		sink(
			formatLog({
				...(sanitize(fields) as object),
				timestamp: new Date().toISOString(),
				level,
				event,
				process: role,
				pid: process.pid,
			}, format, Boolean(environment.MK_WITH_LOG_TIME)),
		);
	};
	return {
		configure(config = {}) {
			configuredLevel = config.level;
			format = config.format ?? 'json';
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
		error: (event, fields) => {
			emit('error', event, fields);
		},
	};
}
