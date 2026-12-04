/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createChartCleanup } from '../modules/chart/public.js';
import { createChartCleanupStore } from '../platform/database/chart/cleanup.js';
import type { RuntimeResources } from './create-runtime.js';

export function createCleanChartsHandler(resources: Pick<RuntimeResources, 'dataSource'>) {
	return createChartCleanup(createChartCleanupStore(resources.dataSource.manager), Date.now);
}
