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
	for (const name of ['file', 'stale socket', 'symlink', 'directory', 'dangling symlink', 'live socket']) {
		const socket = join(directory, `${name}.sock`);
		const reservation = createServer();
		const server = createServer();
		const target = join(directory, 'target');
		if (name === 'file') fs.writeFileSync(socket, 'old file');
		if (name === 'stale socket') execFileSync(process.execPath, ['-e', "require('node:net').createServer().listen(process.argv[1], () => process.exit(0))", socket]);
		if (name === 'symlink') { fs.writeFileSync(target, 'preserve target'); fs.symlinkSync(target, socket); }
		if (name === 'directory') fs.mkdirSync(socket);
		if (name === 'dangling symlink') fs.symlinkSync(join(directory, 'missing'), socket);
		if (name === 'live socket') await new Promise(resolve => reservation.listen(socket, resolve));
		const config = { socket, chmodSocket: '640' };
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
			const extra = {};
			if (name === 'symlink') extra.target = fs.readFileSync(target, 'utf8');
			if (name === 'live socket') {
				extra.oldListening = reservation.listening;
				await new Promise(resolve => reservation.close(resolve));
				extra.replacementListening = server.listening;
				extra.pathAfterOldClose = fs.existsSync(socket);
			}
			cases.push({ name, ready, ...(mode === undefined ? {} : { mode }), ...(error ? { error } : {}), ...extra });
		} finally {
			if (server.listening) await new Promise(resolve => server.close(resolve));
			if (reservation.listening) await new Promise(resolve => reservation.close(resolve));
		}
	}
} finally {
	await rm(directory, { recursive: true, force: true });
}
assert.deepEqual(cases, [
 { name: 'file', ready: true, mode: 0o640 },
 { name: 'stale socket', ready: true, mode: 0o640 },
 { name: 'symlink', ready: true, mode: 0o640, target: 'preserve target' },
 { name: 'directory', ready: false, error: 'EISDIR' },
 { name: 'dangling symlink', ready: false, error: 'EADDRINUSE' },
 { name: 'live socket', ready: true, mode: 0o640, oldListening: true, replacementListening: true, pathAfterOldClose: false },
]);
console.log(JSON.stringify({ commit, path, sourceSha256: createHash('sha256').update(source).digest('hex'), bodySha256: createHash('sha256').update(body).digest('hex'), node: process.version, umask: process.umask().toString(8), cases }, null, 2));
