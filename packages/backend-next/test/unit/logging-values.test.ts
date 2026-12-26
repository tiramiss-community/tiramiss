/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { createLogger } from '../../src/platform/logger.js';
import { DiagnosticError } from '../../src/application/diagnostic-error.js';

function log(fields: Record<string, unknown>, format: 'json' | 'pretty' = 'json') {
	const lines: string[] = [];
	createLogger('worker', line => lines.push(line), { format }, {}).error('job.failed', fields);
	expect(lines).toHaveLength(1);
	return format === 'json' ? JSON.parse(lines[0]) : JSON.parse(lines[0].slice(lines[0].indexOf(' {') + 1));
}

test.each(['json', 'pretty'] as const)('normal %s output tolerates cyclic attributes and preserves shared references', format => {
	const shared = { value: 42 };
	const fields: Record<string, unknown> = { first: shared, second: shared };
	fields.self = fields;
	expect(log(fields, format)).toMatchObject({ first: shared, second: shared, self: '[Circular]' });
});

test('normalizes bigint, date, non-finite and unsupported values', () => {
	expect(log({ bigint: 42n, date: new Date('2026-12-04T00:00:00Z'), infinity: Infinity, missing: undefined, fn: () => 1 })).toMatchObject({
		bigint: '42', date: '2026-12-04T00:00:00.000Z', infinity: 'Infinity', fn: '[Unsupported]: function',
	});
	expect(log({ missing: undefined })).not.toHaveProperty('missing');
});

test('clips UTF-8 strings without splitting code points at the standard 8KiB limit', () => {
	const value = log({ value: '😀'.repeat(9000) }).value as string;
	expect(Buffer.byteLength(value)).toBeLessThanOrEqual(8192);
	expect(value.endsWith('…[Truncated]')).toBe(true);
	expect(value).not.toContain('\uFFFD');
});

test('limits nested attributes and arrays without dropping process identifiers', () => {
	const nested = { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } };
	const output = log({ nested, items: Array.from({ length: 120 }, (_, i) => i) });
	expect(output.nested.a.b.c.d.e).toBe('[Truncated]');
	expect(output.items).toHaveLength(101);
	expect(output.items.at(-1)).toBe('[Truncated]');
	expect(output).toMatchObject({ event: 'job.failed', process: 'worker', pid: process.pid });
});

test('retains 100 object entries and signals omitted entries', () => {
	const output = log({ data: Object.fromEntries(Array.from({ length: 120 }, (_, i) => [String(i).padStart(3, '0'), i])) });
	expect(Object.keys(output.data)).toHaveLength(101);
	expect(output.data['[Truncated]']).toBe('[Truncated]');
});

test('bounds the serialized attributes including escaped strings and large keys', () => {
	const output = log({ data: Object.fromEntries(Array.from({ length: 100 }, (_, i) => ['key' + i, '\u0000'.repeat(8192)])), ['z'.repeat(100000)]: 'large key' });
	const { timestamp: _timestamp, level: _level, event: _event, process: _process, pid: _pid, ...fields } = output;
	expect(Buffer.byteLength(JSON.stringify(fields))).toBeLessThanOrEqual(65536);
	expect(output).toMatchObject({ event: 'job.failed', process: 'worker' });
});

test('does not evaluate sensitive getters and survives failing ordinary getters', () => {
	let sensitiveReads = 0;
	const fields = { get token() {
		sensitiveReads++; throw new Error('secret');
	}, get broken() {
		throw new Error('broken');
	} };
	expect(log(fields)).toMatchObject({ token: '[REDACTED]', broken: '[Unsupported]: property access failed' });
	expect(sensitiveReads).toBe(0);
});

test('preserves safe error diagnostics while normalizing cyclic details and code', () => {
	const details: Record<string, unknown> = { token: 'secret' };
	details.self = details;
	const raw = new Error('private raw message');
	Object.assign(raw, { code: 42n });
	expect(log({ diagnostic: new DiagnosticError('FAILED', details), error: raw })).toMatchObject({
		diagnostic: { name: 'DiagnosticError', code: 'FAILED', details: { token: '[REDACTED]', self: '[Circular]' } }, error: { name: 'Error', code: '42' },
	});
});

test('stops reading broad attributes when escaped UTF-8 consumes the byte budget', () => {
	let reads = 0;
	const item = { get text() {
		reads++; return '\u0000'.repeat(8192);
	} };
	const output = log({ matrix: Array.from({ length: 100 }, () => Array.from({ length: 100 }, () => item)) });
	expect(reads).toBeLessThanOrEqual(2);
	const { timestamp: _timestamp, level: _level, event: _event, process: _process, pid: _pid, ...fields } = output;
	expect(Buffer.byteLength(JSON.stringify(fields))).toBeLessThanOrEqual(65536);
});

test('omits oversized keys while retaining later ordinary diagnostic fields', () => {
	let reads = 0;
	const fields: Record<string, unknown> = { error: new DiagnosticError('FAILED', {}), jobId: 'job-1' };
	Object.defineProperty(fields, 'a'.repeat(8193), {
		enumerable: true,
		get() {
			reads++;
			return 'ignored';
		},
	});
	const output = log(fields);
	expect(output).toMatchObject({ error: { name: 'DiagnosticError', code: 'FAILED' }, jobId: 'job-1', '[Truncated]': '[Truncated]' });
	expect(reads).toBe(0);
	expect(Object.keys(output)).not.toContain('a'.repeat(8193));
});

test('omitted undefined attributes do not consume the budget for later diagnostics', () => {
	const fields: Record<string, unknown> = Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`a${index}${'x'.repeat(8190)}`, undefined]));
	let sensitiveReads = 0;
	Object.defineProperty(fields, 'authorization', {
		enumerable: true,
		get() {
			sensitiveReads++;
			throw new Error('must not read');
		},
	});
	fields.error = new DiagnosticError('FAILED', {});
	fields.jobId = 'job-1';
	const output = log(fields);
	expect(output).toMatchObject({ authorization: '[REDACTED]', error: { name: 'DiagnosticError', code: 'FAILED' }, jobId: 'job-1' });
	expect(sensitiveReads).toBe(0);
	expect(Object.keys(output).filter(key => key.startsWith('a') && key !== 'authorization')).toEqual([]);
});

test('wide attribute selection retains the same UTF-16 first 100 keys independent of insertion order', () => {
	const names = ['2', '10', '1', '__proto__', ...Array.from({ length: 70 }, (_, index) => `ascii${index}`),
		...Array.from({ length: 40 }, (_, index) => String.fromCodePoint(0x10000 + index)),
		...Array.from({ length: 20 }, (_, index) => String.fromCodePoint(0xe000 + index))];
	const fields: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
	const reads: string[] = [];
	for (const key of [...names].reverse()) {
		Object.defineProperty(fields, key, {
			enumerable: true,
			get() {
				reads.push(key);
				return key;
			},
		});
	}
	Object.defineProperty(fields, '000_not_enumerable', { value: 'omitted' });
	const output = log({ data: fields });
	const expected = [...names].sort().slice(0, 100);
	expect(Object.keys(output.data).filter(key => key !== '[Truncated]').sort()).toEqual(expected);
	expect(reads).toEqual(expected);
	expect(output.data['[Truncated]']).toBe('[Truncated]');
});

test('skips an unaffordable key before reading its getter and retains later small fields', () => {
	const fields: Record<string, unknown> = Object.fromEntries(Array.from({ length: 5 }, (_, index) => [`a${index}`, 'x'.repeat(8192)]));
	let reads = 0;
	Object.defineProperty(fields, 'b' + '\u0000'.repeat(8191), {
		enumerable: true,
		get() {
			reads++;
			throw new Error('unaffordable getter');
		},
	});
	fields.jobId = 'job-1';
	const output = log(fields);
	expect(output).toMatchObject({ jobId: 'job-1', '[Truncated]': '[Truncated]' });
	expect(reads).toBe(0);
});

test('final object trimming skips an oversized attribute and keeps later diagnostics', () => {
	const fields: Record<string, unknown> = Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`a${index}`, 'x'.repeat(index === 7 ? 7168 : 8192)]));
	fields.b = Array.from({ length: 50 }, () => ({ ['a'.repeat(8193)]: 1 }));
	fields.error = new DiagnosticError('FAILED', {});
	fields.jobId = 'job-1';
	const output = log(fields);
	expect(output).toMatchObject({ error: { name: 'DiagnosticError', code: 'FAILED' }, jobId: 'job-1', '[Truncated]': '[Truncated]' });
	expect(output).not.toHaveProperty('b');
	const { timestamp: _timestamp, level: _level, event: _event, process: _process, pid: _pid, ...attributes } = output;
	expect(Buffer.byteLength(JSON.stringify(attributes))).toBeLessThanOrEqual(65536);
});

test('checks signed bigint digit limits before formatting oversized values', () => {
	const positiveLimit = 10n ** 8192n;
	const negativeLimit = -(10n ** 8191n);
	expect(log({ value: positiveLimit }).value).toBe('[Truncated]');
	expect(log({ value: negativeLimit }).value).toBe('[Truncated]');
	expect(log({ value: positiveLimit - 1n }).value).toBe('9'.repeat(8192));
	expect(log({ value: negativeLimit + 1n }).value).toBe('-' + '9'.repeat(8191));
	expect(log({ value: 10n ** 1_000_000n }).value).toBe('[Truncated]');
});

test('preserves nested post-save diagnostic codes and adapter failure details', () => {
	const cause = Object.assign(new Error('private connection details'), { code: '42P01' });
	const adapter = new DiagnosticError('NOTE_FEATURED_REDIS_FAILED', { failures: [{ command: 'zincrby', error: cause }] });
	const featured = new DiagnosticError('NOTE_FEATURED_FAILED', { failures: [{ kind: 'global', error: adapter }] });
	const outer = new DiagnosticError('NOTE_POST_SAVE_FAILED', { failures: [{ step: 'featured', error: featured }] });
	const output = log({ error: outer });
	expect(output.error).toMatchObject({ code: 'NOTE_POST_SAVE_FAILED', details: { failures: [{ step: 'featured', error: {
		code: 'NOTE_FEATURED_FAILED', details: { failures: [{ kind: 'global', error: {
			code: 'NOTE_FEATURED_REDIS_FAILED', details: { failures: [{ command: 'zincrby', error: { name: 'Error', code: '42P01' } }] },
		} }] },
	} }] } });
	expect(JSON.stringify(output)).not.toContain('private connection details');
});

test('trusted diagnostic details remain bounded across nested and cyclic errors', () => {
	let error = new DiagnosticError('LEAF', { value: 42 });
	for (let index = 0; index < 12; index++) {
		error = new DiagnosticError('WRAPPED', { cause: error });
	}
	const nested = log({ error });
	expect(JSON.stringify(nested)).toContain('[Truncated]');
	expect(JSON.stringify(nested)).not.toContain('LEAF');
	const cyclic = new DiagnosticError('CYCLIC', {});
	cyclic.details.error = cyclic;
	expect(log({ error: cyclic }).error.details.error).toBe('[Circular]');
});
