/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { mkdtemp, rm, lstat } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const commit = '8e07cf085adf7009583d234a208e30436f020e26';
const path = 'packages/backend/src/server/ServerService.ts';
const source = execFileSync('git', ['show', `${commit}:${path}`], { encoding: 'utf8' });
const start = source.indexOf('\t\ttry {\n\t\t\tif (this.config.socket)');
const end = source.indexOf('\n\t}\n\n\t@bindThis', start);
assert(start !== -1 && end > start);
const body = source.slice(start, end);
const launch = new (Object.getPrototypeOf(async function () {}).constructor)('fs', 'fastify', 'handleListenError', body);
const directory = await mkdtemp(join(tmpdir(), 'socket-source-565-'));
const cases = [];
try {
	for (const name of ['mode', 'malformed-mode', 'missing-parent', 'occupied-tcp']) {
		const socket = join(directory, name === 'missing-parent' ? 'missing/http.sock' : `${name}.sock`);
		const reservation = createServer();
		const server = createServer();
		let config;
		if (name === 'occupied-tcp') {
			await new Promise(resolve => reservation.listen(0, '0.0.0.0', resolve));
			config = { port: reservation.address().port };
		} else {
			config = { socket, chmodSocket: name === 'malformed-mode' ? '640invalid' : '640' };
		}
		let error;
		let ready = false;
		const fastify = {
			listen: options => new Promise((resolve, reject) => {
				server.once('error', reject);
				server.listen(options, resolve);
			}),
			ready: async () => { ready = true; },
		};
		try {
			await launch.call({ config }, fs, fastify, caught => { error = caught.code; });
			const mode = ready && config.socket ? (await lstat(socket)).mode & 0o777 : undefined;
			cases.push({ name, ready, ...(mode === undefined ? {} : { mode }), ...(error ? { error } : {}) });
		} finally {
			if (server.listening) await new Promise(resolve => server.close(resolve));
			if (reservation.listening) await new Promise(resolve => reservation.close(resolve));
		}
	}
} finally {
	await rm(directory, { recursive: true, force: true });
}
assert.deepEqual(cases, [
	{ name: 'mode', ready: true, mode: 0o640 },
	{ name: 'malformed-mode', ready: false, error: 'ERR_INVALID_ARG_VALUE' },
	{ name: 'missing-parent', ready: false, error: 'EACCES' },
	{ name: 'occupied-tcp', ready: false, error: 'EADDRINUSE' },
]);
console.log(JSON.stringify({ commit, path, sourceSha256: createHash('sha256').update(source).digest('hex'), bodySha256: createHash('sha256').update(body).digest('hex'), node: process.version, umask: process.umask().toString(8), cases }, null, 2));
