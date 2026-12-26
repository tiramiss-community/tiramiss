/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import type { IdMethod } from '../application/id-method.js';
import type { SearchScope } from '../application/search-scope.js';
import type { RedisOptions } from 'ioredis';

export interface DatabaseConnectionConfig {
	host: string;
	port: number;
	database: string;
	username: string;
	password: string;
}

export interface DatabaseConfig extends DatabaseConnectionConfig {
	replicas?: DatabaseConnectionConfig[];
	disableCache?: boolean;
	extra: Record<string, unknown>;
}

export interface RedisConfig extends RedisOptions {
	prefix: string;
}

export interface RoleCacheConfig {
	rolesTtlMs: number;
	assignmentsTtlMs: number;
	assignmentsMaxEntries: number;
}

/** 本家と同じ名前・意味の設定キー。未指定は undefined のまま持ち、使う側で既定値を決める。 */
export interface OutboundHttpConfig {
	proxy?: string;
	proxyBypassHosts?: string[];
	allowedPrivateNetworks?: string[];
	outgoingAddress?: string;
	deliverJobConcurrency?: number;
}

/** 本家と同じ名前・意味の deliver queue の設定キー。未指定は undefined のまま持ち、使う側で本家と同じく `??` で既定値を決める。 */
export interface DeliverJobConfig {
	deliverJobPerSec?: number;
	deliverJobMaxAttempts?: number;
}

export interface MeilisearchConfig {
	host: string; port: string | number; apiKey: string; ssl?: boolean; index: string;
	scope?: SearchScope;
}
export interface RuntimeConfig {
	pidFile?: string;
	proxySmtp?: string;
	logging?: import('./logging.js').LoggingConfig;
	deactivateAntennaThreshold?: number;
	enableIpRateLimit?: boolean;
	maxFileSize?: number;
	disableHsts?: boolean;
	trustProxy?: boolean | number | string | string[];
	fulltextSearch?: { provider?: string };
	meilisearch?: MeilisearchConfig;
	id: IdMethod;
	roleCache: RoleCacheConfig;
	url: string;
	/** 本家どおり、url は正規化前の設定ファイルの値を使う。環境変数で与えた場合は `(undefined)` になる。 */
	userAgent: string;
	outboundHttp: OutboundHttpConfig;
	deliverJob: DeliverJobConfig;
	database: DatabaseConfig;
	redis: RedisConfig;
	redisForJobQueue: RedisConfig;
	redisForPubsub: RedisConfig;
	redisForReactions?: RedisConfig;
	redisForTimelines?: RedisConfig;
	perChannelMaxNoteCacheCount?: number;
	noteMedia?: { mediaProxy: string; externalMediaProxyEnabled: boolean; videoThumbnailGenerator?: string };
	http: { port?: number; socket?: string; chmodSocket?: string };
	processes: { workerCount: number; startupTimeoutMs: number; shutdownTimeoutMs: number };
}
