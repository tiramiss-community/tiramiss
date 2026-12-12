/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { readFileSync } from 'node:fs';
import { projectRecordedChanges } from './parallel-inputs.mjs';

const record = new URL('../docs/superpowers/compatibility/user-webhook/compatibility-predecessor.json', import.meta.url);
const { files } = JSON.parse(readFileSync(record));

export function projectFollowWebhookInput(path, actual) {
	const binding = Object.hasOwn(files, path) ? files[path] : undefined;
	if (!binding) {
		return actual;
	}
	return projectRecordedChanges([binding], actual, binding.previousSha256);
}
