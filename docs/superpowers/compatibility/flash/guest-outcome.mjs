/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';

export async function observeGuestCall(run, ApiError) {
	try {
		await run();
		return 'OK';
	} catch (error) {
		assert(error instanceof ApiError && typeof error.code === 'string', `Unexpected source gate failure: ${error?.message ?? error}`);
		return error.code;
	}
}
