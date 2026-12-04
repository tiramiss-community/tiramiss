/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const revision = '8e07cf085adf7009583d234a208e30436f020e26';
const path = 'packages/backend/src/core/QueueService.ts';
const directory = process.argv[process.argv.indexOf('--upstream') + 1];
assert(process.argv.includes('--upstream') && directory, 'Pass --upstream <git repository containing the pinned commit>');
const source = execFileSync('git', ['-C', directory, 'show', `${revision}:${path}`], { encoding: 'utf8' });
const definitions = source.match(/const REPEATABLE_SYSTEM_JOB_DEF = (\[[\s\S]*?\]);/)[1];
const start = source.indexOf('\t\tfor (const def of REPEATABLE_SYSTEM_JOB_DEF)');
const end = source.indexOf('\n\t}\n\n\t@bindThis', start);
assert(start > 0 && end > start);
const upserts = [];
const removed = [];
const fixture = [
	'tickCharts', 'resyncCharts', 'cleanCharts', 'aggregateRetention', 'clean',
	'checkExpiredMutings', 'bakeBufferedReactions', 'checkModeratorsActivity', 'cleanRemoteNotes',
].map(key => ({ key, name: 'old-name' }));
fixture.push({ key: 'old-chart-key', name: 'cleanCharts' });
const queue = {
	upsertJobScheduler(key, schedule, template) {
		upserts.push({ key, schedule, template });
		return Promise.resolve();
	},
	getJobSchedulers: async () => fixture,
	removeJobScheduler(key) {
		removed.push(key);
		return Promise.resolve(true);
	},
};
runInNewContext(`const REPEATABLE_SYSTEM_JOB_DEF = ${definitions};\n(function() {${source.slice(start, end)}\n}).call({systemQueue: queue});`, { queue });
await new Promise(setImmediate);
const observations = JSON.parse(JSON.stringify({
	upstream: { revision, path, sha256: createHash('sha256').update(source).digest('hex') },
	upserts, fixture, removed,
}));
const target = new URL('./source-observations.json', import.meta.url);
if (process.argv.includes('--write')) {
	writeFileSync(target, JSON.stringify(observations, null, '\t') + '\n');
} else {
	assert.deepEqual(observations, JSON.parse(readFileSync(target, 'utf8')));
}
console.log(`PASS pinned scheduler registration (${upserts.length}) and obsolete key removal (${removed.length})`);
