/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createBackgroundWork } from '../../src/platform/background-work.js';
import type { BackgroundWork, StartTiming } from '../../src/platform/background-work.js';

const timings: StartTiming[] = ['now', 'microtask', 'nextTask'];

const flush = () => vi.advanceTimersByTimeAsync(0);

const unexpected = vi.fn();

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>(done => {
		resolve = done;
	});
	return { promise, resolve };
}

function watch(promise: Promise<unknown>) {
	const state = { settled: false };
	const settle = () => {
		state.settled = true;
	};
	void promise.then(settle, settle);
	return state;
}

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
	expect(unexpected).not.toHaveBeenCalled();
});

describe('starting', () => {
	test('runs at once, one microtask later, or in the next task', async () => {
		const work = createBackgroundWork();
		const order: string[] = [];
		const record = (name: string) => async () => {
			order.push(name);
		};

		setImmediate(() => order.push('earlier task'));
		work.start('nextTask', record('nextTask'), unexpected);
		setImmediate(() => order.push('later task'));
		queueMicrotask(() => order.push('earlier microtask'));
		work.start('microtask', record('microtask'), unexpected);
		queueMicrotask(() => order.push('later microtask'));
		work.start('now', record('now'), unexpected);
		order.push('caller');
		for (let i = 0; i < 20; i++) {
			await Promise.resolve();
		}
		order.push('microtasks done');
		await flush();

		expect(order).toEqual([
			'now', 'caller', 'earlier microtask', 'microtask', 'later microtask', 'microtasks done', 'earlier task', 'nextTask', 'later task',
		]);
	});

	test.each(timings)('hands a synchronous throw to the failure callback, not to the caller (%s)', async timing => {
		const work = createBackgroundWork();
		const error = new Error('thrown');
		const failures: unknown[] = [];

		work.start(timing, () => {
			throw error;
		}, failure => failures.push(failure));
		expect(failures).toEqual([]);
		await flush();

		expect(failures).toEqual([error]);
		await work.idle();
	});

	test.each(timings)('hands a rejection to the failure callback once (%s)', async timing => {
		const work = createBackgroundWork();
		const error = new Error('rejected');
		const failures: unknown[] = [];

		work.start(timing, () => Promise.reject(error), failure => failures.push(failure));
		await flush();

		expect(failures).toEqual([error]);
		await work.idle();
	});

	test.each(timings)('turns a function into one that starts it without waiting (%s)', async timing => {
		const work = createBackgroundWork();
		const calls: unknown[] = [];
		const failures: unknown[] = [];
		const error = new Error('rejected');
		const run = work.createStarter(timing, async (noteId: string, count: number) => {
			calls.push([noteId, count]);
			if (count === 2) {
				throw error;
			}
		}, (failure, noteId, count) => failures.push([failure, noteId, count]));

		expect(run('a', 1)).toBeUndefined();
		run('b', 2);
		expect(calls).toEqual(timing === 'now' ? [['a', 1], ['b', 2]] : []);
		await flush();

		expect(calls).toEqual([['a', 1], ['b', 2]]);
		expect(failures).toEqual([[error, 'b', 2]]);
	});

	test('reports the failure of a started promise before another waiter sees it', async () => {
		const work = createBackgroundWork();
		const blocked = deferred();
		const order: string[] = [];
		const tasks = [Promise.reject(new Error('first')), blocked.promise];
		for (const task of tasks) {
			work.track(task, () => order.push('reported'));
		}

		await Promise.all(tasks).catch(() => order.push('caller'));
		expect(order).toEqual(['reported', 'caller']);

		const idle = watch(work.idle());
		await flush();
		expect(idle.settled).toBe(false);
		blocked.resolve();
		await flush();
		expect(idle.settled).toBe(true);
	});
});

describe('starting after a delay', () => {
	test('starts when the time has passed', async () => {
		const work = createBackgroundWork();
		const run = vi.fn(async () => {});
		work.startAfter(3000, run, unexpected);

		await vi.advanceTimersByTimeAsync(2999);
		expect(run).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(run).toHaveBeenCalledTimes(1);
	});

	test.each([
		['a synchronous throw', () => {
			throw new Error('failed');
		}],
		['a rejection', () => Promise.reject(new Error('failed'))],
	])('hands %s to the failure callback', async (_name, run) => {
		const work = createBackgroundWork();
		const failures: unknown[] = [];
		work.startAfter(3000, run, error => failures.push(error));

		await vi.advanceTimersByTimeAsync(3000);
		expect(failures).toEqual([new Error('failed')]);
	});

	test('cancels only the work whose cancel function is called', async () => {
		const work = createBackgroundWork();
		const cancelled = vi.fn(async () => {});
		const kept = vi.fn(async () => {});
		const cancel = work.startAfter(3000, cancelled, unexpected);
		work.startAfter(3000, kept, unexpected);

		cancel();
		await vi.advanceTimersByTimeAsync(3000);
		expect(cancelled).not.toHaveBeenCalled();
		expect(kept).toHaveBeenCalledTimes(1);
	});

	test('still waits for started work after a late cancel', async () => {
		const work = createBackgroundWork();
		const blocked = deferred();
		const cancel = work.startAfter(3000, () => blocked.promise, unexpected);
		await vi.advanceTimersByTimeAsync(3000);

		cancel();
		const closing = watch(work.close());
		await flush();
		expect(closing.settled).toBe(false);
		blocked.resolve();
		await flush();
		expect(closing.settled).toBe(true);
	});

	test('on close cancels what has not started and waits for what is running', async () => {
		const work = createBackgroundWork();
		const blocked = deferred();
		const waiting = vi.fn(async () => {});
		work.startAfter(1000, () => blocked.promise, unexpected);
		work.startAfter(3000, waiting, unexpected);
		await vi.advanceTimersByTimeAsync(1000);

		const closing = watch(work.close());
		await vi.advanceTimersByTimeAsync(3000);
		expect(closing.settled).toBe(false);
		blocked.resolve();
		await flush();
		expect(closing.settled).toBe(true);
		expect(waiting).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});

	test('never starts what is registered while closing, and does not refuse it', async () => {
		const work = createBackgroundWork();
		const blocked = deferred();
		const late = vi.fn(async () => {});
		work.track(blocked.promise, unexpected);
		const closing = work.close();

		const cancel = work.startAfter(3000, late, unexpected);
		await vi.advanceTimersByTimeAsync(3000);
		expect(late).not.toHaveBeenCalled();
		expect(cancel).not.toThrow();
		blocked.resolve();
		await closing;
	});

	test('does not hold up waiting for idle', async () => {
		const work = createBackgroundWork();
		const run = vi.fn(async () => {});
		work.startAfter(3000, run, unexpected);

		await work.idle();
		expect(run).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(3000);
		expect(run).toHaveBeenCalledTimes(1);
	});
});

describe.each(['idle', 'close'] as const)('waiting with %s', method => {
	test('waits for a child registered while waiting for its parent', async () => {
		const work = createBackgroundWork();
		const parent = deferred();
		const child = deferred();
		work.start('now', async () => {
			await parent.promise;
			work.start('nextTask', () => child.promise, unexpected);
		}, unexpected);

		const waiting = watch(work[method]());
		parent.resolve();
		await flush();
		expect(waiting.settled).toBe(false);
		child.resolve();
		await flush();
		expect(waiting.settled).toBe(true);
	});

	test.each(timings)('waits for accepted work that has not begun yet (%s)', async timing => {
		const work = createBackgroundWork();
		const run = vi.fn(async () => {});
		work.start(timing, run, unexpected);

		const waiting = work[method]();
		await flush();
		await waiting;
		expect(run).toHaveBeenCalledTimes(1);
	});

	test('carries on when the failure callback itself fails', async () => {
		const work = createBackgroundWork();
		const blocked = deferred();
		work.start('now', () => Promise.reject(new Error('failed')), () => {
			throw new Error('log failed');
		});
		work.start('now', () => Promise.reject(new Error('failed')), async () => {
			throw new Error('log failed later');
		});
		work.track(blocked.promise, unexpected);

		const promise = work[method]();
		const waiting = watch(promise);
		await flush();
		expect(waiting.settled).toBe(false);
		blocked.resolve();
		await expect(promise).resolves.toBeUndefined();
	});
});

describe('closing', () => {
	test.each<[string, (work: BackgroundWork, run: () => Promise<void>) => void]>([
		['start', (work, run) => work.start('now', run, unexpected)],
		['createStarter', (work, run) => work.createStarter('now', run, unexpected)()],
		['startAfter', (work, run) => {
			work.startAfter(1000, run, unexpected);
		}],
	])('waits for the very work that closes it before its first await (%s)', async (_name, begin) => {
		const work = createBackgroundWork();
		const blocked = deferred();
		const waits: ReturnType<typeof watch>[] = [];
		begin(work, () => {
			waits.push(watch(work.idle()), watch(work.close()));
			return blocked.promise;
		});

		await vi.advanceTimersByTimeAsync(1000);
		expect(waits).toEqual([{ settled: false }, { settled: false }]);
		blocked.resolve();
		await flush();
		expect(waits).toEqual([{ settled: true }, { settled: true }]);
	});

	test('stops the sources before waiting, so that nothing new starts', async () => {
		const work = createBackgroundWork();
		const blocked = deferred();
		const run = vi.fn(async () => {});
		const timer = setInterval(() => work.start('now', run, unexpected), 1000);
		work.onClose(() => clearInterval(timer));
		await vi.advanceTimersByTimeAsync(1000);
		expect(run).toHaveBeenCalledTimes(1);

		work.track(blocked.promise, unexpected);
		const closing = work.close();
		await vi.advanceTimersByTimeAsync(5000);
		blocked.resolve();
		await closing;
		await vi.advanceTimersByTimeAsync(5000);
		expect(run).toHaveBeenCalledTimes(1);
	});

	test('waits for a source that takes time to stop and for the work it still starts', async () => {
		const work = createBackgroundWork();
		const stopped = deferred();
		const last = deferred();
		work.onClose(() => stopped.promise);
		const closing = watch(work.close());
		await flush();
		expect(closing.settled).toBe(false);

		work.track(last.promise, unexpected);
		stopped.resolve();
		await flush();
		expect(closing.settled).toBe(false);
		last.resolve();
		await flush();
		expect(closing.settled).toBe(true);
	});

	test('stops the other sources and finishes the work when a source fails to stop, then reports it', async () => {
		const work = createBackgroundWork();
		const blocked = deferred();
		const thrown = new Error('thrown');
		const rejected = new Error('rejected');
		const stop = vi.fn();
		work.onClose(() => {
			throw thrown;
		});
		work.onClose(() => Promise.reject(rejected));
		work.onClose(stop);
		work.track(blocked.promise, unexpected);

		const promise = work.close();
		const closing = watch(promise);
		await flush();
		expect(stop).toHaveBeenCalledTimes(1);
		expect(closing.settled).toBe(false);
		blocked.resolve();
		await expect(promise).rejects.toMatchObject({ code: 'BACKGROUND_SOURCE_STOP_FAILED', details: { failures: [thrown, rejected] } });
	});

	test('stops a source at once when it is registered while closing', async () => {
		const work = createBackgroundWork();
		const blocked = deferred();
		const stop = vi.fn();
		work.track(blocked.promise, unexpected);
		const closing = work.close();

		work.onClose(stop);
		expect(stop).toHaveBeenCalledTimes(1);
		blocked.resolve();
		await closing;
		expect(stop).toHaveBeenCalledTimes(1);
	});

	test('waits for a source registered while closing to stop, and reports its failure', async () => {
		const work = createBackgroundWork();
		const running = deferred();
		const stopping = deferred();
		const error = new Error('stop failed');
		work.track(running.promise, unexpected);
		const promise = work.close();
		const closing = watch(promise);

		work.onClose(async () => {
			await stopping.promise;
			throw error;
		});
		running.resolve();
		await flush();
		expect(closing.settled).toBe(false);
		stopping.resolve();
		await expect(promise).rejects.toMatchObject({ code: 'BACKGROUND_SOURCE_STOP_FAILED', details: { failures: [error] } });
	});

	test('stops each source once when a source closes it again', async () => {
		const work = createBackgroundWork();
		const stop = vi.fn(() => {
			// 二重に走ると再帰が止まらないので、壊れていても回数の確認まで進める。
			if (stop.mock.calls.length < 5) {
				void work.close();
			}
		});
		const other = vi.fn();
		work.onClose(stop);
		work.onClose(other);

		await work.close();
		expect(stop).toHaveBeenCalledTimes(1);
		expect(other).toHaveBeenCalledTimes(1);
	});

	test('stops each source once however often it is closed', async () => {
		const work = createBackgroundWork();
		const stop = vi.fn();
		work.onClose(stop);

		await Promise.all([work.close(), work.close()]);
		await work.close();
		expect(stop).toHaveBeenCalledTimes(1);
	});

	test('either waits for or refuses work registered just as the wait ends', async () => {
		const outcomes = new Set<string>();
		for (let delay = 0; delay < 20; delay++) {
			const work = createBackgroundWork();
			const last = deferred();
			let finished = false;
			work.track(last.promise, unexpected);
			const closing = work.close().then(() => finished);

			last.resolve();
			for (let i = 0; i < delay; i++) {
				await Promise.resolve();
			}
			try {
				work.start('nextTask', async () => {
					finished = true;
				}, unexpected);
			} catch {
				outcomes.add('refused');
				await closing;
				continue;
			}
			await flush();
			expect(await closing).toBe(true);
			outcomes.add('waited');
		}
		expect(outcomes).toEqual(new Set(['waited', 'refused']));
	});

	test('refuses every registration afterwards, without running it', async () => {
		const work = createBackgroundWork();
		const run = vi.fn(async () => {});
		const starter = work.createStarter('now', run, unexpected);
		await work.close();

		const closed = expect.objectContaining({ code: 'BACKGROUND_WORK_CLOSED' });
		expect(() => work.start('now', run, unexpected)).toThrow(closed);
		expect(() => starter()).toThrow(closed);
		expect(() => work.startAfter(0, run, unexpected)).toThrow(closed);
		expect(() => work.track(Promise.resolve(), unexpected)).toThrow(closed);
		expect(() => work.onClose(run)).toThrow(closed);
		await flush();
		expect(run).not.toHaveBeenCalled();
	});

	test('does not wait for a started promise it refuses', async () => {
		const work = createBackgroundWork();
		const refused = deferred();
		await work.close();

		expect(() => work.track(refused.promise, unexpected)).toThrow();
		const idle = watch(work.idle());
		await flush();
		expect(idle.settled).toBe(true);
		refused.resolve();
	});

	test('still reports the failure of a started promise it refuses', async () => {
		const work = createBackgroundWork();
		const error = new Error('rejected');
		const failures: unknown[] = [];
		await work.close();

		expect(() => work.track(Promise.reject(error), failure => failures.push(failure))).toThrow();
		await flush();
		expect(failures).toEqual([error]);
	});
});
