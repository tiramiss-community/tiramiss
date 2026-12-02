/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStaticAssetsApi } from '../http/static-assets-api.js';
import { createStaticAssetReader, proxyVite, type StaticAssetRoots } from '../platform/static-assets.js';

export function createStaticAssetsHttp(config: { url: string }, overrides: { roots?: StaticAssetRoots; built?: boolean; vitePort?: string; embedVitePort?: string; headersTimeoutMs?: number } = {}) {
	const root = fileURLToPath(new URL('../../../../', import.meta.url));
	const roots = overrides.roots ?? {
		staticAssets: fileURLToPath(new URL('../../assets/', import.meta.url)),
		clientAssets: resolve(root, 'packages/frontend/assets'),
		assets: resolve(root, 'built/_frontend_dist_'),
		frontendViteOut: resolve(root, 'built/_frontend_vite_'),
		frontendEmbedViteOut: resolve(root, 'built/_frontend_embed_vite_'),
		swAssets: resolve(root, 'built/_sw_dist_'),
		tarball: resolve(root, 'built/tarball'),
	};
	const origin = new URL(config.url).origin.replace(/:\d+$/, '');
	const vitePort = overrides.vitePort ?? process.env.VITE_PORT ?? '5173';
	const embedVitePort = overrides.embedVitePort ?? process.env.EMBED_VITE_PORT ?? '5174';
	return createStaticAssetsApi({
		built: overrides.built ?? existsSync(resolve(roots.frontendEmbedViteOut, 'manifest.json')),
		file: createStaticAssetReader(roots),
		proxy: (request, target, embed) => proxyVite(request, target, new URL(`${origin}:${embed ? embedVitePort : vitePort}`), overrides.headersTimeoutMs),
	});
}
