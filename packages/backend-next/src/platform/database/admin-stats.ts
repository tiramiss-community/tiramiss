/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import type { DataSource } from 'typeorm';
import type { AdminStatsPorts } from '../../modules/admin-stats/public.js';

export function createAdminStatsReader(source: DataSource): Pick<AdminStatsPorts, 'indexes' | 'tables'> {
	// PostgreSQL catalogue statistics have no upstream Entity or portable QueryBuilder equivalent.
	return {
		indexes: () => source.query('SELECT * FROM pg_indexes;'),
		tables: () => source.query(`
			SELECT relname AS "table", reltuples as "count", pg_total_relation_size(C.oid) AS "size"
			FROM pg_class C LEFT JOIN pg_namespace N ON (N.oid = C.relnamespace)
			WHERE nspname NOT IN ('pg_catalog', 'information_schema')
				AND C.relkind <> 'i'
				AND nspname !~ '^pg_toast';`),
	};
}
