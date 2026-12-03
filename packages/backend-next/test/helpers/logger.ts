/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createLogger } from '../../src/platform/logger.js';
import type { LoggingConfig } from '../../src/config/logging.js';

/** Diagnostic assertions opt into output explicitly instead of inheriting test-mode quiet. */
export function createTestLogger(role: string, sink?: (line: string) => void, configuration?: LoggingConfig) {
	return createLogger(role, sink, configuration, { NODE_ENV: process.env.NODE_ENV === 'test' ? 'development' : process.env.NODE_ENV });
}
