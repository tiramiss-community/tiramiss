/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { logBootDiagnostics } from '../../src/platform/boot-diagnostics.js';

const root = new URL('../../../../docs/superpowers/compatibility/boot-diagnostics/', import.meta.url);
const observations = JSON.parse(readFileSync(new URL('source-observations.json', root), 'utf8')) as { cases: { environment: string | null; records: { domain: string; level: string; message: string }[] }[] };

test('saved observations are reproduced by literal pinned source functions without Git', () => {
	expect(JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL('reference.cjs', root)), '--fixtures'], { encoding: 'utf8' }))).toEqual(observations);
});

test.each(observations.cases)('normalized diagnostic facts and levels match fixed source: NODE_ENV=$environment', observation => {
	const lines: string[] = [];
	const environment = observation.environment === null ? {} : { NODE_ENV: observation.environment };
	logBootDiagnostics('supervisor', undefined, {
		environment,
		machine: { hostname: () => 'machine-578', platform: 'linux', arch: 'x64', cpus: () => [{}, {}], totalmem: () => 8 * 1024 ** 3, freemem: () => 3.25 * 1024 ** 3, version: 'v24.17.0' },
		sink: line => lines.push(line),
	});
	const actual = lines.map(line => {
		const record = JSON.parse(line);
		const messages: Record<string, () => string> = {
			'boot.environment': () => record.environment === null ? 'NODE_ENV is not set' : `NODE_ENV: ${record.environment}`,
			'boot.environment.not_production': () => 'The environment is not in production mode.',
			'boot.environment.production_warning': () => 'DO NOT USE FOR PRODUCTION PURPOSE!',
			'boot.machine.hostname': () => `Hostname: ${record.hostname}`,
			'boot.machine.platform': () => `Platform: ${record.platform} Arch: ${record.arch}`,
			'boot.machine.resources': () => `CPU: ${record.cpuCores} core MEM: ${record.totalMemoryGiB}GB (available: ${record.availableMemoryGiB}GB)`,
			'boot.nodejs': () => `Version ${record.version} detected.`,
		};
		return { domain: record.domain, level: record.level, message: messages[record.event]() };
	});
	const expected = environment.NODE_ENV === 'test' ? [] : observation.records.filter(record => environment.NODE_ENV !== 'production' || record.level !== 'debug');
	expect(actual).toEqual(expected);
});
