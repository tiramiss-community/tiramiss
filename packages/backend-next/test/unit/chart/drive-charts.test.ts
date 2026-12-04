/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import observations from '../../../../../docs/superpowers/compatibility/drive-charts/source-observations.json' with { type: 'json' };
import { createNoteCharts, type ChartSeries } from '../../../src/modules/chart/public.js';

for (const item of observations.reads) {
	test(`pinned drive history ${item.series}/${item.span}/${item.offset}/${item.limit}/${item.scenario}`, async () => {
		const charts = createNoteCharts({
			async save() {
				throw new Error('read must not save');
			},
			async read(_series, group, _span, from, to) {
				const rows = item.rows.filter(row => group === null || row.group === group).sort((a, b) => b.date - a.date);
				const selected = rows.filter(row => row.date >= from && row.date <= to);
				if (selected.length === 0) {
					return rows.slice(0, 1);
				}
				if (selected.at(-1)!.date !== from) {
					const previous = rows.find(row => row.date < from);
					if (previous) {
						selected.push(previous);
					}
				}
				return selected;
			},
		}, () => item.now);
		const result = charts.read(item.series as ChartSeries, item.span as 'hour' | 'day', item.limit, item.offset, item.series === 'perUserDrive' ? 'alice' : null);
		if ('expectedError' in item) {
			await expect(result).rejects.toThrow(item.expectedError);
		} else {
			await expect(result).resolves.toEqual(item.expected);
		}
	});
}
