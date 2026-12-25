/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

export interface AccessLogMetadata {
	method: string;
	route: string | null;
	statusCode: number;
	durationMs: number;
	responseSizeBytes: number | null;
	errorType?: string;
}

export interface Logger {
	debug?(event: string, fields?: Record<string, unknown>): void;
	warn?(event: string, fields?: Record<string, unknown>): void;
	info(event: string, fields?: Record<string, unknown>): void;
	error(event: string, fields?: Record<string, unknown>, redact?: (key: string) => boolean): void;
	writeAccess?(record: AccessLogMetadata): void;
}
