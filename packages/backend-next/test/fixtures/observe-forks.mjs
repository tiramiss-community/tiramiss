/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

const fork = childProcess.fork;
childProcess.fork = function (...args) {
	const child = fork.apply(this, args);
	process.send?.({ type: 'observed-fork', pid: child.pid });
	return child;
};
syncBuiltinESMExports();
