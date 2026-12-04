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

export function formatLog(record: LogRecord, format: 'pretty' | 'json', withLogTime: boolean): string {
	if (format === 'json') {
		return JSON.stringify(record);
	}
	const { timestamp, level, event, process: role, pid, ...fields } = record;
	const escaped = (value: string) => JSON.stringify(value).slice(1, -1);
	let line = `${labels[level]} ${pid}\t[${escaped(role)}]\t${escaped(event)}`;
	if (withLogTime) {
		const date = new Date(timestamp);
		const time = [date.getHours(), date.getMinutes(), date.getSeconds()].map(part => String(part).padStart(2, '0')).join(':');
		line = `${time} ${line}`;
	}
	if (Object.keys(fields).length) {
		line += ` ${JSON.stringify(fields)}`;
	}
	return line;
}
