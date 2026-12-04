/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import type { EntityManager } from 'typeorm';
import type { ChartCleanupInput } from '../../../modules/chart/public.js';

export function createChartCleanupStore(manager: EntityManager) {
	return {
		async clear({ series, span, metrics, after, before }: ChartCleanupInput): Promise<void> {
			const table = (span === 'hour' ? '__chart__' : '__chart_day__') + series.replace(/[A-Z]/g, char => '_' + char.toLowerCase());
			// These existing upstream tables need no new schema or writer registration for cleanup.
			const columns = Object.fromEntries(metrics.map(metric => ['unique_temp___' + metric.replaceAll('.', '_'), () => "'{}'::varchar[]"]));
			await manager.createQueryBuilder().update(table).set(columns)
				.where('date > :after', { after }).andWhere('date < :before', { before }).execute();
		},
	};
}
