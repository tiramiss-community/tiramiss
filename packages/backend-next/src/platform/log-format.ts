/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

const labels = { debug: 'VERB', info: 'INFO', warn: 'WARN', error: 'ERR ', fatal: 'ERR ' };

export interface LogRecord extends Record<string, unknown> {
	timestamp: string;
	level: keyof typeof labels;
	event: string;
	process: string;
	pid: number;
}

export interface AccessLogMetadata {
	method: string;
	route: string | null;
	statusCode: number;
	durationMs: number;
	responseSizeBytes: number | null;
	errorType?: string;
}

interface AccessLogRecord extends AccessLogMetadata {
	type: 'access';
	timestamp: string;
	processId: number;
	isPrimary: boolean;
	workerId: number | null;
}

function formatTime(timestamp: string): string {
	const date = new Date(timestamp);
	return [date.getHours(), date.getMinutes(), date.getSeconds()].map(part => String(part).padStart(2, '0')).join(':');
}

export function formatLog(record: LogRecord, format: 'pretty' | 'json', withLogTime: boolean): string {
	if (format === 'json') {
		return JSON.stringify(record);
	}
	const { timestamp, level, event, process: role, pid, ...fields } = record;
	const escaped = (value: string) => JSON.stringify(value).slice(1, -1);
	let line = `${labels[level]} ${pid}\t[${escaped(role)}]\t${escaped(event)}`;
	if (withLogTime) {
		line = `${formatTime(timestamp)} ${line}`;
	}
	if (Object.keys(fields).length) {
		line += ` ${JSON.stringify(fields)}`;
	}
	return line;
}

export function formatAccessLog(record: AccessLogRecord, format: 'pretty' | 'json', withLogTime: boolean): string {
	if (format === 'json') {
		return JSON.stringify(record);
	}
	const { method, route, statusCode, durationMs, responseSizeBytes, errorType, isPrimary, workerId, timestamp } = record;
	const label = labels[statusCode >= 500 ? 'error' : statusCode >= 400 ? 'warn' : 'info'];
	const size = responseSizeBytes == null ? '-' : `${responseSizeBytes}B`;
	const time = withLogTime ? `${formatTime(timestamp)} ` : '';
	const details = errorType === undefined ? '' : ` ${JSON.stringify({ errorType })}`;
	return `${time}${label} ${isPrimary ? '*' : workerId}\t[access]\t${method} ${route ?? '-'} ${statusCode} ${durationMs.toFixed(2)}ms ${size}${details}`;
}
