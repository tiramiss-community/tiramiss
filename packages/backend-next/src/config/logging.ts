/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { DiagnosticError } from '../application/diagnostic-error.js';

export const logLevels = ['debug', 'info', 'warn', 'error', 'fatal', 'off'] as const;
export type LogLevelSetting = typeof logLevels[number];
const statusClasses = ['2xx', '3xx', '4xx', '5xx'] as const;
type StatusClass = typeof statusClasses[number];
const defaultAccessBodyMaxBytes = 16 * 1024;
const maxAccessBodyBytes = 128 * 1024;

export interface AccessLoggingConfig {
	readonly statusClasses: readonly StatusClass[];
	readonly bodies: {
		readonly request: boolean;
		readonly response: boolean;
		readonly maxBytes: number;
	};
}

export interface LoggingConfig {
	readonly format?: 'pretty' | 'json';
	readonly level?: LogLevelSetting;
	readonly domains?: Readonly<Record<string, LogLevelSetting>>;
	readonly access?: AccessLoggingConfig;
}

function invalid(field: string): never {
	throw new DiagnosticError('INVALID_CONFIG', { field });
}

function parseAccessConfig(value: unknown): AccessLoggingConfig | undefined {
	if (value == null) {
		return undefined;
	}
	if (typeof value !== 'object' || Array.isArray(value)) {
		return invalid('logging.access');
	}
	const raw = value as { statusClasses?: unknown; bodies?: unknown };
	const selected = new Set<StatusClass>();
	if (raw.statusClasses !== undefined) {
		if (!Array.isArray(raw.statusClasses)) {
			return invalid('logging.access.statusClasses');
		}
		for (const [index, status] of raw.statusClasses.entries()) {
			if (!statusClasses.includes(status)) {
				return invalid(`logging.access.statusClasses[${index}]`);
			}
			selected.add(status);
		}
	}

	const resolved = { statusClasses: [...selected], bodies: { request: false, response: false, maxBytes: defaultAccessBodyMaxBytes } };
	if (raw.bodies !== undefined) {
		if (typeof raw.bodies !== 'object' || raw.bodies === null || Array.isArray(raw.bodies)) {
			return invalid('logging.access.bodies');
		}
		const bodies = raw.bodies as Record<string, unknown>;
		for (const side of ['request', 'response'] as const) {
			const enabled = bodies[side];
			if (enabled !== undefined) {
				if (typeof enabled !== 'boolean') {
					return invalid(`logging.access.bodies.${side}`);
				}
				resolved.bodies[side] = enabled;
			}
		}
		const maxBytes = bodies.maxBytes;
		if (maxBytes !== undefined) {
			if (typeof maxBytes !== 'number' || !Number.isSafeInteger(maxBytes) || maxBytes <= 0 || maxBytes > maxAccessBodyBytes) {
				return invalid('logging.access.bodies.maxBytes');
			}
			resolved.bodies.maxBytes = maxBytes;
		}
	}
	return resolved;
}

export function parseLoggingConfig(value: unknown): LoggingConfig | undefined {
	if (value == null) {
		return undefined;
	}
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
	const access = parseAccessConfig(source.access);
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
	return {
		...(source.format != null ? { format: source.format as 'pretty' | 'json' } : {}),
		level: configuredLevel,
		domains,
		...(access ? { access } : {}),
	};
}
