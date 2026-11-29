/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import * as os from 'node:os';
import type { DataSource } from 'typeorm';
import type { Redis } from 'ioredis';

export async function readAdminServerInfo(source: DataSource, redis: Redis) {
	const si = await import('systeminformation');
	const mem = await si.mem();
	const fs = await si.fsSize();
	const netInterface = await si.networkInterfaceDefault();
	const redisInfo = await redis.info('Server');
	return {
		machine: os.hostname(), os: os.platform(), node: process.version,
		psql: await source.query('SHOW server_version').then(rows => rows[0].server_version),
		redis: redisInfo.match(/^redis_version:(.*)/m)?.[1],
		cpu: { model: os.cpus()[0].model, cores: os.cpus().length },
		mem: { total: mem.total }, fs: { total: fs[0].size, used: fs[0].used },
		net: { interface: netInterface },
	};
}
