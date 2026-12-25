/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { load } from 'js-yaml';
import { parseAllowedPrivateNetworks } from '../application/allowed-private-networks.js';
import { DiagnosticError } from '../application/diagnostic-error.js';
import { idMethods, type IdMethod } from '../application/id-method.js';
import { parseLoggingConfig } from './logging.js';
import { upstreamRelease } from './upstream-release.js';
import type { SearchScope } from '../application/search-scope.js';
import type { DatabaseConnectionConfig, DeliverJobConfig, OutboundHttpConfig, RedisConfig, RuntimeConfig } from './types.js';

type ObjectValue = Record<string, unknown>;

function object(value: unknown, name: string): ObjectValue {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new DiagnosticError('INVALID_CONFIG', { field: name });
	}
	return value as ObjectValue;
}

function text(value: unknown, name: string, empty = false): string {
	if (typeof value !== 'string' || (!empty && !value)) {
		throw new DiagnosticError('INVALID_CONFIG', { field: name });
	}
	return value;
}

function positive(value: unknown, name: string, max = Number.MAX_SAFE_INTEGER): number {
	if (!Number.isSafeInteger(value) || (value as number) <= 0 || (value as number) > max) {
		throw new DiagnosticError('INVALID_CONFIG', { field: name });
	}
	return value as number;
}

function optional<T>(value: unknown, parse: (value: unknown) => T): T | undefined {
	return value == null ? undefined : parse(value);
}

function texts(value: unknown, name: string): string[] {
	if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
		throw new DiagnosticError('INVALID_CONFIG', { field: name });
	}
	return [...value];
}

// 本家は値を検査せずに `??` で既定値を補う。0 も既定値に置き換えないため、ここでも数であることだけを確かめる。
function number(value: unknown, name: string): number {
	if (typeof value !== 'number') {
		throw new DiagnosticError('INVALID_CONFIG', { field: name });
	}
	return value;
}

function outboundHttp(source: ObjectValue): OutboundHttpConfig {
	const allowedPrivateNetworks = optional(source.allowedPrivateNetworks, value => texts(value, 'allowedPrivateNetworks'));

	// 本家は接続のたびに parse し、不正な CIDR では遮断前に未捕捉例外となって接続を通してしまう。
	// backend-next は子プロセスごと停止するため、承認済みの差異として起動時に拒否する。
	for (const [index, network] of (allowedPrivateNetworks ?? []).entries()) {
		try {
			parseAllowedPrivateNetworks([network]);
		} catch {
			throw new DiagnosticError('INVALID_CONFIG', { field: 'allowedPrivateNetworks', index });
		}
	}

	return {
		// 空文字は本家と同じく「指定なし」として扱われるので、ここでは拒否しない。
		proxy: optional(source.proxy, value => text(value, 'proxy', true)),
		proxyBypassHosts: optional(source.proxyBypassHosts, value => texts(value, 'proxyBypassHosts')),
		allowedPrivateNetworks,
		outgoingAddress: optional(source.outgoingAddress, value => text(value, 'outgoingAddress', true)),
		deliverJobConcurrency: optional(source.deliverJobConcurrency, value => number(value, 'deliverJobConcurrency')),
	};
}

function deliverJob(source: ObjectValue): DeliverJobConfig {
	return {
		deliverJobPerSec: optional(source.deliverJobPerSec, value => number(value, 'deliverJobPerSec')),
		deliverJobMaxAttempts: optional(source.deliverJobMaxAttempts, value => number(value, 'deliverJobMaxAttempts')),
	};
}

function databaseReplicas(source: ObjectValue): DatabaseConnectionConfig[] | undefined {
	if (source.dbReplications != null && typeof source.dbReplications !== 'boolean') {
		throw new DiagnosticError('INVALID_CONFIG', { field: 'dbReplications' });
	}
	if (!source.dbReplications) {
		return undefined;
	}
	if (!Array.isArray(source.dbSlaves)) {
		throw new DiagnosticError('INVALID_CONFIG', { field: 'dbSlaves' });
	}
	return source.dbSlaves.map((value, index) => {
		const field = `dbSlaves[${index}]`;
		const replica = object(value, field);
		return {
			host: text(replica.host, `${field}.host`),
			port: positive(replica.port, `${field}.port`, 65535),
			database: text(replica.db, `${field}.db`),
			username: text(replica.user, `${field}.user`),
			password: text(replica.pass, `${field}.pass`, true),
		};
	});
}

function redis(value: unknown, host: string): RedisConfig {
	const source = object(value, 'redis');
	const prefix = text(source.prefix ?? host, 'redis.prefix');
	const db = source.db ?? 0;

	if (!Number.isSafeInteger(db) || (db as number) < 0) {
		throw new DiagnosticError('INVALID_CONFIG', { field: 'redis.db' });
	}

	return {
		...source,
		host: text(source.host, 'redis.host'),
		port: positive(source.port, 'redis.port', 65535),
		password: source.pass === undefined ? undefined : text(source.pass, 'redis.pass', true),
		db: db as number,
		prefix,
		keyPrefix: `${prefix}:`,
		family: (source.family ?? 0) as number,
	} as RedisConfig;
}

function searchConfig(source: ObjectValue): Pick<RuntimeConfig, 'fulltextSearch' | 'meilisearch'> {
	const fulltextSearch = optional(source.fulltextSearch, value => {
		const provider = object(value, 'fulltextSearch').provider;
		return { provider: optional(provider, value => text(value, 'fulltextSearch.provider', true)) };
	});
	// 本家は選択されていない provider の Meili 設定を参照しない。
	if (fulltextSearch?.provider !== 'meilisearch') {
		return { fulltextSearch };
	}
	if (source.meilisearch == null) {
		throw new DiagnosticError('INVALID_CONFIG', { field: 'meilisearch' });
	}
	const meilisearch = optional(source.meilisearch, value => {
		const config = object(value, 'meilisearch');
		const scope = config.scope == null ? undefined : Array.isArray(config.scope) ? texts(config.scope, 'meilisearch.scope') : text(config.scope, 'meilisearch.scope');
		if (typeof scope === 'string' && scope !== 'local' && scope !== 'global') {
			throw new DiagnosticError('INVALID_CONFIG', { field: 'meilisearch.scope' });
		}
		if (config.ssl != null && typeof config.ssl !== 'boolean') {
			throw new DiagnosticError('INVALID_CONFIG', { field: 'meilisearch.ssl' });
		}
		return { host: text(config.host, 'meilisearch.host'), port: typeof config.port === 'number' ? number(config.port, 'meilisearch.port') : text(config.port, 'meilisearch.port'), apiKey: text(config.apiKey, 'meilisearch.apiKey', true), index: text(config.index, 'meilisearch.index', true), ssl: config.ssl as boolean | undefined, scope: scope as SearchScope | undefined };
	});
	return { fulltextSearch, meilisearch };
}

export async function loadConfig(
	options: { configFile?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<RuntimeConfig> {
	const env = options.env ?? process.env;
	const configDir = fileURLToPath(new URL('../../../../.config/', import.meta.url));
	const path =
		options.configFile ??
		resolve(configDir, env.MISSKEY_CONFIG_YML ?? (env.NODE_ENV === 'test' ? 'test.yml' : 'default.yml'));
	const source = object(load(await readFile(path, 'utf8')), 'configuration');

	let url: URL;
	try {
		url = new URL(text(source.url ?? env.MISSKEY_URL, 'url'));
	} catch {
		throw new DiagnosticError('INVALID_CONFIG', { field: 'url' });
	}
	if (!['http:', 'https:'].includes(url.protocol)) {
		throw new DiagnosticError('INVALID_CONFIG', { field: 'url' });
	}

	const db = object(source.db, 'db');
	const replicas = databaseReplicas(source);
	const specific = source.backendNext === undefined ? {} : object(source.backendNext, 'backendNext');
	const cache = specific.roleCache === undefined ? {} : object(specific.roleCache, 'backendNext.roleCache');
	const baseRedis = redis(source.redis, url.host);
	const socket = source.socket === undefined ? undefined : text(source.socket, 'socket');
	const port = source.port ?? (env.PORT === undefined ? undefined : Number(env.PORT));

	const id = text(source.id ?? 'aidx', 'id').toLowerCase() as IdMethod;
	if (!idMethods.includes(id)) {
		throw new DiagnosticError('INVALID_CONFIG', { field: 'id' });
	}

	return {
		id,
		logging: parseLoggingConfig(source.logging),
		pidFile: optional(source.pidFile, value => text(value, 'pidFile', true)),
		proxySmtp: optional(source.proxySmtp, value => text(value, 'proxySmtp', true)),
		deactivateAntennaThreshold: source.deactivateAntennaThreshold == null ? 7 * 86400000 : number(source.deactivateAntennaThreshold, 'deactivateAntennaThreshold'),
		enableIpRateLimit: optional(source.enableIpRateLimit, value => {
			if (typeof value !== 'boolean') {
				throw new DiagnosticError('INVALID_CONFIG', { field: 'enableIpRateLimit' });
			}
			return value;
		}),
		maxFileSize: optional(source.maxFileSize, value => number(value, 'maxFileSize')),
		disableHsts: optional(source.disableHsts, value => {
			if (typeof value !== 'boolean') {
				throw new DiagnosticError('INVALID_CONFIG', { field: 'disableHsts' });
			}
			return value;
		}),
		trustProxy: optional(source.trustProxy, value => {
			if (typeof value === 'boolean' || typeof value === 'number') {
				return value;
			}
			return Array.isArray(value) ? texts(value, 'trustProxy') : text(value, 'trustProxy');
		}),
		...searchConfig(source),
		url: url.origin,
		userAgent: `Misskey/${upstreamRelease.version} (${source.url})`,
		outboundHttp: outboundHttp(source),
		deliverJob: deliverJob(source),
		roleCache: {
			rolesTtlMs: positive(cache.rolesTtlMs ?? 30000, 'roleCache.rolesTtlMs'),
			assignmentsTtlMs: positive(cache.assignmentsTtlMs ?? 30000, 'roleCache.assignmentsTtlMs'),
			assignmentsMaxEntries: positive(cache.assignmentsMaxEntries ?? 10000, 'roleCache.assignmentsMaxEntries'),
		},
		database: {
			host: text(db.host, 'db.host'),
			port: positive(db.port, 'db.port', 65535),
			database: text(db.db ?? env.DATABASE_DB, 'db.db'),
			username: text(db.user ?? env.DATABASE_USER, 'db.user'),
			password: text(db.pass ?? env.DATABASE_PASSWORD ?? '', 'db.pass', true),
			disableCache: optional(db.disableCache, value => {
				if (typeof value !== 'boolean') {
					throw new DiagnosticError('INVALID_CONFIG', { field: 'db.disableCache' });
				}
				return value;
			}),
			extra: db.extra === undefined ? {} : object(db.extra, 'db.extra'),
			...(replicas === undefined ? {} : { replicas }),
		},
		redis: baseRedis,
		redisForJobQueue: source.redisForJobQueue ? redis(source.redisForJobQueue, url.host) : baseRedis,
		redisForPubsub: source.redisForPubsub ? redis(source.redisForPubsub, url.host) : baseRedis,
		redisForReactions: source.redisForReactions ? redis(source.redisForReactions, url.host) : undefined,
		redisForTimelines: source.redisForTimelines ? redis(source.redisForTimelines, url.host) : baseRedis,
		perChannelMaxNoteCacheCount: source.perChannelMaxNoteCacheCount == null ? 1000 : number(source.perChannelMaxNoteCacheCount, 'perChannelMaxNoteCacheCount'),
		noteMedia: {
			mediaProxy: source.mediaProxy ? text(source.mediaProxy, 'mediaProxy').replace(/\/$/, '') : `${url.origin}/proxy`,
			externalMediaProxyEnabled: Boolean(source.mediaProxy && text(source.mediaProxy, 'mediaProxy').replace(/\/$/, '') !== `${url.origin}/proxy`),
			videoThumbnailGenerator: source.videoThumbnailGenerator ? text(source.videoThumbnailGenerator, 'videoThumbnailGenerator').replace(/\/$/, '') : undefined,
		},
		http: {
			socket,
			port: socket && port === undefined ? undefined : positive(port, 'port', 65535),
			chmodSocket: source.chmodSocket === undefined ? undefined : text(source.chmodSocket, 'chmodSocket'),
		},
		processes: {
			workerCount: positive(specific.workerCount ?? 1, 'workerCount'),
			startupTimeoutMs: positive(specific.startupTimeoutMs ?? 30000, 'startupTimeoutMs'),
			shutdownTimeoutMs: positive(specific.shutdownTimeoutMs ?? 30000, 'shutdownTimeoutMs'),
		},
	};
}
