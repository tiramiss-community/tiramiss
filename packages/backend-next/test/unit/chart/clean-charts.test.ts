/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test, vi } from 'vitest';
import { createChartCleanup, chartCleanupSeries } from '../../../src/modules/chart/clean-charts.js';
import observations from '../../../../../docs/superpowers/compatibility/chart-clean/source-observations.json' with { type: 'json' };

const now = Date.UTC(2026, 11, 4, 23, 59, 43, 789);

test('all twelve series keep the pinned order, only unique series clear both spans, and the time window retains seconds', async () => {
	const clear = vi.fn(async () => {});
	const clock = vi.fn(() => now);
	await createChartCleanup({ clear }, clock).clean();
	expect(chartCleanupSeries.map(series => series.name)).toEqual(observations.cases[0].events);
	expect(clock).toHaveBeenCalledTimes(12);
	expect(clear.mock.calls).toEqual(observations.series.flatMap(series => series.calls.map(call => [{ series: series.name, span: call.span, metrics: series.metrics, after: call.gt, before: call.lt }])));
});

test('series are sequential while hour and day begin together', async () => {
	let release!: () => void;
	const events: string[] = [];
	const cleanup = createChartCleanup({ async clear(input) {
		events.push(input.series + ':' + input.span);
		if (input.series === 'federation' && input.span === 'hour') {
			await new Promise<void>(resolve => {
			release = resolve;
		});
		}
	} }, () => now);
	const pending = cleanup.clean();
	await vi.waitFor(() => expect(events).toEqual(['federation:hour', 'federation:day']));
	release();
	await pending;
	expect(events).toEqual(['federation:hour', 'federation:day', 'activeUsers:hour', 'activeUsers:day', 'perUserPv:hour', 'perUserPv:day']);
});

test('a span failure skips later series but idle waits for its in-flight sibling', async () => {
	let release!: () => void;
	const failure = Error('hour failed');
	const events: string[] = [];
	const cleanup = createChartCleanup({ async clear(input) {
		events.push(input.series + ':' + input.span);
		if (input.span === 'hour') {
			throw failure;
		}
		await new Promise<void>(resolve => {
			release = resolve;
		});
	} }, () => now);
	await expect(cleanup.clean()).rejects.toBe(failure);
	let drained = false;
	const waiting = cleanup.idle().then(() => {
		drained = true;
	});
	await Promise.resolve();
	expect(drained).toBe(false);
	expect(events).toEqual(['federation:hour', 'federation:day']);
	release();
	await waiting;
	expect(drained).toBe(true);
});

test('unique metrics and no-op series match all twelve pinned literal schemas', () => {
	expect(chartCleanupSeries).toEqual(observations.series.map(({ name, metrics }) => ({ name, metrics })));
});

test.each(observations.cases.filter(item => ['federation', 'activeUsers', 'perUserPv'].includes(item.fail ?? '')))('stops at pinned failed series $fail', async ({ fail, events, error }) => {
	const attempted: string[] = [];
	const cleanup = createChartCleanup({ async clear(input) {
		if (input.span === 'hour') {
			attempted.push(input.series);
			if (input.series === fail) {
				throw Error(input.series + ' failed');
			}
		}
	} }, () => now);
	await expect(cleanup.clean()).rejects.toThrow(error!);
	expect(attempted).toEqual(events.filter(name => chartCleanupSeries.some(series => series.name === name && series.metrics.length > 0)));
	await cleanup.idle();
});
