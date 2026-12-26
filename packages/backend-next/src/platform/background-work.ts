/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { DiagnosticError } from '../application/diagnostic-error.js';

/** すぐ、1マイクロタスクの後、次のタスク。 */
export type StartTiming = 'now' | 'microtask' | 'nextTask';

export type BackgroundWork = ReturnType<typeof createBackgroundWork>;

function launch(timing: StartTiming, run: () => Promise<unknown>): Promise<unknown> {
	switch (timing) {
		case 'now':
			try {
				return run();
			} catch (error) {
				return Promise.reject(error);
			}
		case 'microtask':
			return Promise.resolve().then(run);
		case 'nextTask':
			return new Promise<void>(resolve => {
				setImmediate(resolve);
			}).then(run);
	}
}

/** 待たずに起動した処理を覚え、失敗を渡された関数へ伝え、終了のときに完了を待つ。資源の組ごとに1つ作る。 */
export function createBackgroundWork() {
	const running = new Set<Promise<void>>();
	const delayed = new Set<ReturnType<typeof setTimeout>>();
	const sources: (() => void | Promise<void>)[] = [];
	const stopFailures: unknown[] = [];
	let state: 'open' | 'draining' | 'closed' = 'open';
	let closing: Promise<void> | undefined;

	function assertNotClosed(): void {
		// 待ち終わった後に始まる処理は、誰にも待たれず、解放した接続を使う。
		if (state === 'closed') {
			throw new DiagnosticError('BACKGROUND_WORK_CLOSED', {});
		}
	}

	function report(task: Promise<unknown>, onError: (error: unknown) => void): Promise<void> {
		// 失敗を書けないことを理由に、プロセスを落としたり、残りの処理の待ちを止めたりしない。
		return task.then(() => {}, onError).catch(() => {});
	}

	function remember(begin: () => Promise<unknown>, onError: (error: unknown) => void): void {
		// 始めてから登録すると、処理の同期部分が close や idle を呼んだとき、その処理自身が待たれない。
		let finish!: () => void;
		const finished = new Promise<void>(resolve => {
			finish = resolve;
		});
		running.add(finished);

		void report(begin(), onError).then(() => {
			running.delete(finished);
			finish();
		});
	}

	function track(task: Promise<unknown>, onError: (error: unknown) => void): void {
		if (state === 'closed') {
			// 拒否するときも、処理はすでに始まっている。失敗を受けておかないと、unhandledRejection になる。
			void report(task, onError);
		}
		assertNotClosed();
		remember(() => task, onError);
	}

	function start(timing: StartTiming, run: () => Promise<unknown>, onError: (error: unknown) => void): void {
		assertNotClosed();
		remember(() => launch(timing, run), onError);
	}

	function stopSource(stop: () => void | Promise<void>): void {
		remember(async () => stop(), error => {
			stopFailures.push(error);
		});
	}

	async function idle(): Promise<void> {
		while (running.size > 0) {
			await Promise.all([...running]);
		}
	}

	async function shutDown(): Promise<void> {
		state = 'draining';
		for (const timer of delayed) {
			clearTimeout(timer);
		}
		delayed.clear();
		for (const stop of sources) {
			stopSource(stop);
		}

		// idle が返るまでの間にも登録されうるので、空であることを確かめた、その場で閉じる。
		while (running.size > 0) {
			await idle();
		}
		state = 'closed';

		if (stopFailures.length > 0) {
			throw new DiagnosticError('BACKGROUND_SOURCE_STOP_FAILED', { failures: stopFailures });
		}
	}

	return {
		/** 処理を始める。同期の例外も Promise の失敗も、呼び出し元へは返さず、`onError` へ渡す。 */
		start,

		/** 処理の関数を、呼ぶたびに `start` で始める関数にする。`onError` は、失敗した呼び出しの引数も受け取る。 */
		createStarter<Args extends unknown[]>(
			timing: StartTiming,
			run: (...args: Args) => Promise<unknown>,
			onError: (error: unknown, ...args: Args) => void,
		): (...args: Args) => void {
			return (...args) => start(timing, () => run(...args), error => onError(error, ...args));
		},

		/** 一定の時間の後に始める。返す関数は、始まる前なら取り消し、始まった後は何もしない。 */
		startAfter(delayMs: number, run: () => Promise<unknown>, onError: (error: unknown) => void): () => void {
			assertNotClosed();
			if (state === 'draining') {
				return () => {};
			}
			const timer = setTimeout(() => {
				delayed.delete(timer);
				start('now', run, onError);
			}, delayMs);
			delayed.add(timer);
			return () => {
				clearTimeout(timer);
				delayed.delete(timer);
			};
		},

		/** すでに始めた処理を覚える。 */
		track,

		/** 処理の起動元（タイマーや購読）を止める関数を登録する。`close` が、完了を待つ前に呼ぶ。 */
		onClose(stop: () => void | Promise<void>): void {
			assertNotClosed();
			if (state === 'draining') {
				stopSource(stop);
				return;
			}
			sources.push(stop);
		},

		/** 実行中の処理が無くなるまで待つ。`startAfter` の、まだ始まっていないものは待たない。 */
		idle,

		/** 起動元を止め、始まっていない `startAfter` を取り消し、実行中の処理が無くなるまで待って、以後の登録を拒否する。 */
		close(): Promise<void> {
			if (closing === undefined) {
				// shutDown の戻り値を待って代入すると、停止関数が close を呼んだとき、停止が二重に走る。
				let settle!: (result: Promise<void>) => void;
				closing = new Promise<void>(resolve => {
					settle = resolve;
				});
				settle(shutDown());
			}
			return closing;
		},
	};
}
