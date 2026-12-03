/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { DiagnosticError } from '../platform/diagnostic-error.js';

export const logLevels = ['debug', 'info', 'warn', 'error', 'fatal', 'off'] as const;
export type LogLevelSetting = typeof logLevels[number];
export interface LoggingConfig {
	readonly format?: 'pretty' | 'json';
	readonly level?: LogLevelSetting;
	readonly domains?: Readonly<Record<string, LogLevelSetting>>;
}

export function parseLoggingConfig(value: unknown): LoggingConfig | undefined {
	if (value == null) {
		return undefined;
	}
	const invalid = (field: string): never => {
		throw new DiagnosticError('INVALID_CONFIG', { field });
	};
	// Upstream passes logging through verbatim and reads optional properties, even on scalars/arrays.
	const source = value as Record<string, unknown>;
	if (source.format != null && source.format !== 'pretty' && source.format !== 'json') {
		return invalid('logging.format');
	}
	const level = (value: unknown, field: string): LogLevelSetting | undefined => {
		if (value === undefined) {
			return undefined;
		}
		if (typeof value !== 'string' || !logLevels.includes(value as LogLevelSetting)) {
			return invalid(field);
		}
		return value as LogLevelSetting;
	};
	const configuredLevel = level(source.level, 'logging.level');
	let domains: Record<string, LogLevelSetting> | undefined;
	if (source.domains != null) {
		if (typeof source.domains !== 'object' || Array.isArray(source.domains)) {
			return invalid('logging.domains');
		}
		domains = Object.fromEntries(Object.entries(source.domains).map(([domain, setting]) => {
			// Keep arbitrary config values out of bootstrap diagnostics.
			if (domain.length === 0 || domain.trim() !== domain || domain.split('.').some(segment => segment.length === 0)) {
				return invalid('logging.domains');
			}
			const parsed = level(setting, 'logging.domains');
			if (parsed === undefined) {
				return invalid('logging.domains');
			}
			return [domain, parsed];
		}));
	}
	return { ...(source.format != null ? { format: source.format as 'pretty' | 'json' } : {}), level: configuredLevel, domains };
}
