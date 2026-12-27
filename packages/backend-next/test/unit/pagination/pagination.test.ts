/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { planPagination, planPaginationPerSide } from '../../../src/modules/pagination/pagination.js';
import type { PaginationInput, PaginationPlan } from '../../../src/modules/pagination/pagination.js';

const observations = JSON.parse(readFileSync(new URL('../../../../../docs/superpowers/compatibility/notes-pagination/observations.json', import.meta.url), 'utf8')) as { cursors: { input: PaginationInput; plan: PaginationPlan }[] };
test.each(observations.cursors)('pinned QueryService cursor $input', ({ input, plan }) => {
	expect(planPagination(input, date => `date${date}`)).toEqual(plan);
});

test.each([
	[{}, { order: 'DESC' }],
	[{ sinceId: 'b' }, { sinceId: 'b', order: 'ASC' }],
	[{ untilId: 'd' }, { untilId: 'd', order: 'DESC' }],
	[{ sinceId: 'b', untilId: 'd', sinceDate: 10, untilDate: 20 }, { sinceId: 'b', untilId: 'd', order: 'DESC' }],
	[{ sinceId: 'b', untilDate: 20 }, { sinceId: 'b', order: 'ASC' }],
	[{ untilId: 'd', sinceDate: 10 }, { untilId: 'd', order: 'DESC' }],
	[{ sinceDate: 10 }, { sinceId: 'date10', order: 'ASC' }],
	[{ untilDate: 20 }, { untilId: 'date20', order: 'DESC' }],
	[{ sinceDate: 10, untilDate: 20 }, { sinceId: 'date10', untilId: 'date20', order: 'DESC' }],
	[{ sinceDate: 0, untilDate: 0 }, { order: 'DESC' }],
	[{ sinceDate: null, untilId: null }, { order: 'DESC' }],
])('pagination %j', (input, expected) => {
	expect(planPagination(input, date => `date${date}`)).toEqual(expected);
});

test.each([
	[{}, { order: 'DESC' }],
	[{ sinceId: 'b' }, { sinceId: 'b', order: 'ASC' }],
	[{ untilId: 'd' }, { untilId: 'd', order: 'DESC' }],
	[{ sinceDate: 10 }, { sinceId: 'date10', order: 'ASC' }],
	[{ untilDate: 20 }, { untilId: 'date20', order: 'DESC' }],
	[{ sinceId: 'b', untilId: 'd' }, { sinceId: 'b', untilId: 'd', order: 'DESC' }],
	[{ sinceId: 'b', untilDate: 20 }, { sinceId: 'b', untilId: 'date20', order: 'DESC' }],
	[{ untilId: 'd', sinceDate: 10 }, { sinceId: 'date10', untilId: 'd', order: 'DESC' }],
	[{ sinceDate: 10, untilDate: 20 }, { sinceId: 'date10', untilId: 'date20', order: 'DESC' }],
	[{ sinceId: 'b', sinceDate: 10 }, { sinceId: 'b', order: 'ASC' }],
	[{ untilId: 'd', untilDate: 20 }, { untilId: 'd', order: 'DESC' }],
	[{ sinceId: 'b', untilId: 'd', sinceDate: 10, untilDate: 20 }, { sinceId: 'b', untilId: 'd', order: 'DESC' }],
	[{ sinceDate: 0, untilDate: 0 }, { order: 'DESC' }],
	[{ sinceId: 'b', untilDate: 0 }, { sinceId: 'b', order: 'ASC' }],
	[{ sinceDate: -1 }, { sinceId: 'date-1', order: 'ASC' }],
	[{ sinceId: null, sinceDate: 10, untilId: null, untilDate: null }, { sinceId: 'date10', order: 'ASC' }],
	[{ sinceId: '', sinceDate: 10, untilId: '', untilDate: 20 }, { order: 'DESC' }],
])('per-side pagination %j', (input, expected) => {
	expect(planPaginationPerSide(input, date => `date${date}`)).toEqual(expected);
});
