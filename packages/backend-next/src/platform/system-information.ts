/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import * as os from 'node:os';
import type { SystemInformation } from '../modules/public-status/public.js';

export async function readSystemInformation(): Promise<SystemInformation> {
	const si = await import('systeminformation');
	const mem = await si.mem();
	const fs = await si.fsSize();
	return { hostname: os.hostname(), cpus: os.cpus(), mem, fs };
}
