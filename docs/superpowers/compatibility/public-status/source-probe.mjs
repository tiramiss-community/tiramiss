/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { publicStatusSource, publicStatusSourceMetadata, publicStatusSourceConstants, sourceOnlineStatus } from '../../../../packages/backend-next/test/helpers/public-status-source.ts';

const sources = JSON.parse(readFileSync(new URL('./sources.json', import.meta.url)));
for (const { path, sha256 } of Object.values(sources.sources)) {
	const bytes = execFileSync('git', ['show', `${sources.pin}:${path}`], { cwd: process.env.UPSTREAM_ROOT ?? new URL('../../../..', import.meta.url) });
	assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256);
}
const now = 1780000000000;
const system = { hostname: 'public-machine', cpus: [{ model: 'first cpu' }, { model: 'second cpu' }], mem: { total: 4096, free: 1024 }, fs: [{ size: 8192, used: 2048 }, { size: 16384, used: 0 }] };
const bindings = { Date: { now: () => now }, os: { hostname: () => system.hostname, cpus: () => system.cpus }, require: () => ({ mem: async () => system.mem, fsSize: async () => system.fs }) };
const metadata = Object.fromEntries(['ping', 'server-info', 'get-online-users-count'].map(name => [name, publicStatusSourceMetadata(name)]));
const statuses = [-1, 599999, 600000, 600001, 259199999, 259200000, 259200001].map(elapsed => ({ elapsed, status: sourceOnlineStatus({ hideOnlineStatus: false, lastActiveDate: new Date(now - elapsed) }, now) }));
const machine = [];
for (const enabled of [false, true]) {
	machine.push({ enabled, result: await publicStatusSource('server-info', { serverSettings: { enableServerMachineStats: enabled } }, bindings)() });
}
const output = JSON.stringify({ pin: sources.pin, scope: 'Literal pinned endpoint callbacks/metadata and UserEntityService.getOnlineStatus; injected clock, systeminformation, OS. No upstream full HTTP process.', now, system, metadata, machine, ping: await publicStatusSource('ping', {}, bindings)(), constants: publicStatusSourceConstants(), statuses }, null, 2) + '\n';
const target = new URL('./observations.json', import.meta.url);
if (process.argv[2] === '--write') {
	writeFileSync(target, output);
} else {
	assert.equal(process.argv[2], '--check');
	assert.equal(readFileSync(target, 'utf8'), output);
}
console.log('public-status pinned callbacks, metadata, constants and 7 online boundaries PASS');
