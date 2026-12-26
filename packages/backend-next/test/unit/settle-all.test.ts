/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { setImmediate } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { settleAll } from '../../src/application/settle-all.js';

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason: Error) => void;
	const promise = new Promise<T>((onResolve, onReject) => {
		resolve = onResolve;
		reject = onReject;
	});
	return { promise, resolve, reject };
}

test('waits for every value before reporting a failure', async () => {
	const failing = deferred<string>();
	const pending = deferred<string>();
	const failure = new Error('first');
	let settled = false;
	const result = settleAll([failing.promise, pending.promise]).finally(() => {
		settled = true;
	});
	const rejection = expect(result).rejects.toBe(failure);

	failing.reject(failure);
	await setImmediate();
	expect(settled).toBe(false);

	pending.resolve('done');
	await rejection;
});

test('reports the first failure in the given order, not the earliest one', async () => {
	const first = deferred<string>();
	const second = deferred<string>();
	const third = deferred<string>();
	const secondFailure = new Error('second');
	const rejection = expect(settleAll([first.promise, second.promise, third.promise])).rejects.toBe(secondFailure);

	third.reject(new Error('third'));
	await setImmediate();
	second.reject(secondFailure);
	await setImmediate();
	first.resolve('done');

	await rejection;
});

test('returns the values in the given order, whatever order they finish in', async () => {
	const first = deferred<string>();
	const second = deferred<number>();
	const result = settleAll([first.promise, second.promise, 'plain']);

	second.resolve(2);
	await setImmediate();
	first.resolve('one');

	await expect(result).resolves.toEqual(['one', 2, 'plain']);
});
