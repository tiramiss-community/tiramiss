/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import type { Writable } from 'node:stream';

export function flushLogOutput(timeoutMs: number, output: Writable = process.stdout): Promise<boolean> {
	if (output.destroyed || !output.writable || timeoutMs <= 0) {
		return Promise.resolve(false);
	}

	return new Promise(resolve => {
		let settled = false;
		const finish = (success: boolean) => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timer);
			output.off('error', onError);
			output.off('close', onClose);
			resolve(success);
		};
		const onError = () => finish(false);
		const onClose = () => finish(false);
		const timer = setTimeout(() => finish(false), timeoutMs);
		output.once('error', onError);
		output.once('close', onClose);
		try {
			// The callback follows earlier writes from every logger sharing stdout. Ending stdout would affect other users.
			output.write('', error => {
				// A Writable emits its error after invoking the failed write's callback.
				if (!error) {
					finish(true);
				}
			});
		} catch {
			finish(false);
		}
	});
}
