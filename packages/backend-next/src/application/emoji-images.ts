/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import type { Readable } from 'node:stream';

export interface EmojiImageAssets {
	file(kind: 'fluent' | 'twemoji', name: string, request: { method: string; headers: Record<string, string> }): Promise<{
		status: number;
		headers: Record<string, string>;
		body?: Readable;
		error?: { message: string; code?: string; headers?: Record<string, string> };
	}>;
	badge(name: string): Promise<Buffer>;
}
