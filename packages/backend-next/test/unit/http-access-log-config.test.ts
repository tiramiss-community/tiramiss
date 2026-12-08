/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dump } from 'js-yaml';
import { expect, test } from 'vitest';
import { loadConfig } from '../../src/config/load-config.js';
import { parseLoggingConfig } from '../../src/config/logging.js';
import type { AccessLoggingConfig } from '../../src/config/logging.js';

const observations: {
	configuration: { id: string; nodeEnv?: string; input?: unknown; resolved?: AccessLoggingConfig; error?: string }[];
} = JSON.parse(readFileSync(new URL('../../../../docs/superpowers/compatibility/http-access-log/observations.json', import.meta.url), 'utf8'));

test.each(observations.configuration.filter(item => item.resolved && !item.nodeEnv))('matches fixed upstream configuration ($id)', ({ input, resolved }) => {
	const disabled = { statusClasses: [], bodies: { request: false, response: false, maxBytes: 16384 } };
	expect(parseLoggingConfig({ access: input })?.access ?? disabled).toEqual(resolved);
});

test.each(observations.configuration.filter(item => item.error))('rejects malformed access YAML at loadConfig ($id)', async ({ input, error }) => {
	const dir = await mkdtemp(join(tmpdir(), 'http-access-config-'));
	const configFile = join(dir, 'config.yml');
	try {
		await writeFile(configFile, dump({
			url: 'https://example.test',
			port: 3000,
			db: { host: 'localhost', port: 5432 },
			redis: { host: 'localhost', port: 6379 },
			logging: { access: input },
		}));
		await expect(loadConfig({ configFile, env: { DATABASE_DB: 'test', DATABASE_USER: 'test' } })).rejects.toMatchObject({
			code: 'INVALID_CONFIG',
			details: { field: error!.split(' must ')[0] },
		});
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
