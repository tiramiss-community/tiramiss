/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Script } from 'node:vm';
import ts from 'typescript';
import { expect, test, vi } from 'vitest';

const base = new URL('../../../../docs/superpowers/compatibility/log-output/', import.meta.url);

test('fixed LogManager awaits flush once before closing its backend', async () => {
	const source = readFileSync(new URL('LogManager-shutdown.ts.txt', base), 'utf8');
	const compiled = ts.transpileModule(`class Manager { ${source} }; Manager`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
	const Manager = new Script(compiled).runInNewContext() as new () => { backend: unknown; shutdown(): Promise<void> };
	const manager = new Manager();
	const events: string[] = [];
	let release!: () => void;
	manager.backend = {
		async flush() {
			events.push('flush');
			await new Promise<void>(resolve => {
				release = resolve;
			});
		},
		close() {
			events.push('close');
		},
	};
	const first = manager.shutdown();
	expect(manager.shutdown()).toBe(first);
	expect(events).toEqual(['flush']);
	release();
	await first;
	expect(events).toEqual(['flush', 'close']);
});

test('fixed boot coordinates a single flush with a ten second upper bound and exits even if blocked', async () => {
	vi.useFakeTimers();
	try {
		const source = readFileSync(new URL('shutdown-handler.ts.txt', base), 'utf8');
		const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
		const exports: Record<string, (...args: any[]) => void> = {};
		new Script(compiled).runInNewContext({ exports, setTimeout, clearTimeout, console: { error() {} } });
		const listeners = new Map<string, () => Promise<void>>();
		const exit = vi.fn();
		const flush = vi.fn(() => new Promise<void>(() => {}));
		exports.installShutdownSignalHandlers({
			process: {
				once(signal: string, listener: () => Promise<void>) {
					listeners.set(signal, listener);
				},
			},
			shutdownTasks: [flush], exit,
		});
		const stopping = listeners.get('SIGTERM')!();
		await listeners.get('SIGINT')!();
		expect(flush).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(9999);
		expect(exit).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		await stopping;
		expect(exit).toHaveBeenCalledExactlyOnceWith(0);
	} finally {
		vi.useRealTimers();
	}
});

test('source fixtures retain the exact bytes extracted from the fixed upstream commit', () => {
	for (const [file, expected] of [
		['LogManager-shutdown.ts.txt', 'e55a2ff32d8832d37f0fac1fb0f2f65e6f95aa3b28ef9a7314b3e1b64fd40822'],
		['shutdown-handler.ts.txt', '4c382a1580370602aaa8156f2156dc60707c8af647f3083963de89276e8d30df'],
	]) {
		expect(createHash('sha256').update(readFileSync(new URL(file, base))).digest('hex')).toBe(expected);
	}
});
