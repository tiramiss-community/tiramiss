/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import type { Readable } from 'node:stream';

export type StaticAssetRoot = 'staticAssets' | 'clientAssets' | 'assets' | 'frontendViteOut' | 'frontendEmbedViteOut' | 'swAssets' | 'tarball';

interface StaticAssetResponse {
	status: number;
	headers: Record<string, string>;
	body?: Readable;
	error?: { message: string; headers?: Record<string, string> };
}

export type StaticAssetReader = (root: StaticAssetRoot, pathname: string, request: { method: string; headers: Record<string, string> }, cache: { maxAge: number; immutable?: boolean }) => Promise<StaticAssetResponse>;

export class ViteHeadersTimeout extends Error {
	constructor() {
		super('Gateway Timeout');
	}
}
