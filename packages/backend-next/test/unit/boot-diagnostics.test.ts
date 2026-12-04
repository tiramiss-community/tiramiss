/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test, vi } from 'vitest';
import { logBootDiagnostics } from '../../src/platform/boot-diagnostics.js';
import type { LoggingConfig } from '../../src/config/logging.js';

const machine = { hostname: () => 'machine-578', platform: 'linux', arch: 'x64', cpus: () => [{}, {}], totalmem: () => 8 * 1024 ** 3, freemem: () => 3.25 * 1024 ** 3, version: 'v24.17.0' };

function capture(environment: NodeJS.ProcessEnv = {}, logging?: LoggingConfig) {
	const lines: string[] = [];
	logBootDiagnostics('http', logging, { environment, machine, sink: line => lines.push(line) });
	return lines.map(line => JSON.parse(line));
}

test('development reports the environment, both production warnings, debug machine facts and Node version', () => {
	const records = capture({ NODE_ENV: 'development' });
	expect(records.map(({ level, event, domain }) => ({ level, event, domain }))).toEqual([
		{ level: 'info', event: 'boot.environment', domain: 'core.boot.env' },
		{ level: 'warn', event: 'boot.environment.not_production', domain: 'core.boot.env' },
		{ level: 'warn', event: 'boot.environment.production_warning', domain: 'core.boot.env' },
		{ level: 'debug', event: 'boot.machine.hostname', domain: 'core.boot.machine' },
		{ level: 'debug', event: 'boot.machine.platform', domain: 'core.boot.machine' },
		{ level: 'debug', event: 'boot.machine.resources', domain: 'core.boot.machine' },
		{ level: 'info', event: 'boot.nodejs', domain: 'core.boot.nodejs' },
	]);
	expect(records.every(record => record.process === 'http' && record.pid === process.pid)).toBe(true);
	expect(records[0].environment).toBe('development');
	expect(records[3].hostname).toBe('machine-578');
	expect(records[4]).toMatchObject({ platform: 'linux', arch: 'x64' });
	expect(records[5]).toMatchObject({ cpuCores: 2, totalMemoryGiB: '8.0', availableMemoryGiB: '3.3' });
	expect(records[6].version).toBe('v24.17.0');
});

test('unset NODE_ENV remains distinct from an empty value and does not enumerate environment variables', () => {
	expect(capture({ SECRET_TOKEN: 'private-token' })[0].environment).toBeNull();
	expect(capture({ NODE_ENV: '' })[0].environment).toBe('');
	expect(JSON.stringify(capture({ SECRET_TOKEN: 'private-token' }))).not.toContain('private-token');
});

test('production hides machine details by default and emits no development warning', () => {
	expect(capture({ NODE_ENV: 'production' }).map(record => record.event)).toEqual(['boot.environment', 'boot.nodejs']);
});

test.each([{ MK_QUIET: '1' }, { NODE_ENV: 'test' }])('quiet environment suppresses all diagnostics: %j', environment => {
	expect(capture(environment)).toEqual([]);
});

test('domain hierarchy applies to boot records while preserving the process name', () => {
	const records = capture({ NODE_ENV: 'production' }, { level: 'off', domains: { 'core.boot': 'off', 'core.boot.machine': 'debug' } });
	expect(records.map(record => record.event)).toEqual(['boot.machine.hostname', 'boot.machine.platform', 'boot.machine.resources']);
	expect(records.every(record => record.process === 'http')).toBe(true);
});

test('verbose reveals machine diagnostics but cannot override a disabled domain', () => {
	expect(capture({ NODE_ENV: 'production', MK_VERBOSE: '1' }).filter(record => record.level === 'debug')).toHaveLength(3);
	expect(capture({ NODE_ENV: 'production', MK_VERBOSE: '1' }, { domains: { 'core.boot.machine': 'off' } }).filter(record => record.level === 'debug')).toEqual([]);
});

function failingMachineReads() {
	const unavailable = () => {
		throw new Error('private-machine-read-failure');
	};
	return { hostname: vi.fn(unavailable), cpus: vi.fn(unavailable), totalmem: vi.fn(unavailable), freemem: vi.fn(unavailable) };
}

test('suppressed machine diagnostics do not collect hostname, CPU or memory facts', () => {
	const reads = failingMachineReads();
	logBootDiagnostics('http', undefined, { environment: { NODE_ENV: 'production' }, sink: () => {}, machine: { ...machine, ...reads } });
	for (const read of Object.values(reads)) {
		expect(read).toHaveBeenCalledTimes(0);
	}
});

test('verbose machine getter failures are contained and subsequent diagnostics continue', () => {
	const reads = failingMachineReads();
	const lines: string[] = [];
	logBootDiagnostics('http', undefined, { environment: { NODE_ENV: 'production', MK_VERBOSE: '1' }, sink: line => lines.push(line), machine: { ...machine, ...reads } });
	for (const read of Object.values(reads)) {
		expect(read).toHaveBeenCalledTimes(1);
	}

	const records = lines.map(line => JSON.parse(line));
	expect(records.map(record => record.event)).toEqual(['boot.environment', 'boot.machine.hostname', 'boot.machine.platform', 'boot.machine.resources', 'boot.nodejs']);
	expect(records[1].hostname).toBe('[Unsupported]: property access failed');
	expect(records[3]).toMatchObject({ cpuCores: '[Unsupported]: property access failed', totalMemoryGiB: '[Unsupported]: property access failed', availableMemoryGiB: '[Unsupported]: property access failed' });
	expect(records.at(-1)).toMatchObject({ event: 'boot.nodejs', version: machine.version });
	expect(lines.join('\n')).not.toContain('private-machine-read-failure');
});
