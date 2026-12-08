/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { expect, test } from 'vitest';
import { parseLoggingConfig } from '../../src/config/logging.js';
import { createHttpAccessLog } from '../../src/http/access-log.js';
import { createLogger } from '../../src/platform/logger.js';

const config = parseLoggingConfig({ access: { statusClasses: ['2xx'] } });

function response() {
	const incoming = new IncomingMessage(new Socket());
	incoming.method = 'GET';
	return { incoming, outgoing: new ServerResponse(incoming) };
}

test('a failed access sink preserves later finish listeners', () => {
	const logger = createLogger('http', () => {
		throw new Error('sink unavailable');
	}, config, { NODE_ENV: 'development' });
	const access = createHttpAccessLog(config, logger)!;
	const { incoming, outgoing } = response();
	access.observe(incoming, outgoing);
	let laterListener = false;
	outgoing.once('finish', () => {
		laterListener = true;
	});
	expect(() => outgoing.emit('finish')).not.toThrow();
	expect(laterListener).toBe(true);
});

test('writeHead with an undefined reason retains the third-argument headers and its return value', () => {
	const lines: string[] = [];
	const logger = createLogger('http', line => lines.push(line), config, { NODE_ENV: 'development' });
	const access = createHttpAccessLog(config, logger)!;
	const { incoming, outgoing } = response();
	access.observe(incoming, outgoing);
	expect(outgoing.writeHead(200, undefined, { 'Content-Length': '3', 'X-Preserved': 'yes' })).toBe(outgoing);
	const serialized = (outgoing as ServerResponse & { _header: string })._header;
	expect(serialized).toContain('Content-Length: 3\r\n');
	expect(serialized).toContain('X-Preserved: yes\r\n');
	outgoing.emit('finish');
	expect(JSON.parse(lines[0])).toMatchObject({ statusCode: 200, responseSizeBytes: 3 });
});
