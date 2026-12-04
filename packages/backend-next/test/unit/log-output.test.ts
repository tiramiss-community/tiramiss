/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { Writable } from 'node:stream';
import { afterEach, expect, test, vi } from 'vitest';
import { flushLogOutput } from '../../src/platform/log-output.js';

afterEach(() => vi.useRealTimers());

test('waits for all earlier writes without closing the shared output', async () => {
	const delivered: string[] = [];
	const output = new Writable({
		write(chunk, _encoding, callback) {
			setTimeout(() => {
				delivered.push(chunk.toString());
				callback();
			}, 5);
		},
	});
	output.write('first\n');
	output.write('last\n');
	expect(await flushLogOutput(1000, output)).toBe(true);
	expect(delivered.join('')).toBe('first\nlast\n');
	expect(output.writable).toBe(true);
	expect(output.listenerCount('error')).toBe(0);
	expect(output.listenerCount('close')).toBe(0);
	output.destroy();
});

test('a blocked output reaches its deadline and removes listeners', async () => {
	vi.useFakeTimers();
	let release!: () => void;
	const output = new Writable({
		write(_chunk, _encoding, callback) {
			release = callback;
		},
	});
	output.write('blocked');
	const result = flushLogOutput(25, output);
	await vi.advanceTimersByTimeAsync(25);
	expect(await result).toBe(false);
	expect(output.listenerCount('error')).toBe(0);
	expect(output.listenerCount('close')).toBe(0);
	release();
	output.destroy();
});

test('reports a failed write without rejecting or leaking its error listener', async () => {
	const output = new Writable({
		write(_chunk, _encoding, callback) {
			setImmediate(() => callback(new Error('output failed')));
		},
	});
	output.write('last diagnostic');
	expect(await flushLogOutput(1000, output)).toBe(false);
	expect(output.listenerCount('error')).toBe(0);
});

test('reports an output closed before its pending write completes', async () => {
	const output = new Writable({ write() {} });
	output.write('last diagnostic');
	const result = flushLogOutput(1000, output);
	output.destroy();
	expect(await result).toBe(false);
});

test('an already closed output fails promptly', async () => {
	const output = new Writable({
		write(_chunk, _encoding, callback) {
			callback();
		},
	});
	output.destroy();
	expect(await flushLogOutput(1000, output)).toBe(false);
});
