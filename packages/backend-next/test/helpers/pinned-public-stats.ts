/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(new URL('../fixtures/database-options/stats.ts.txt', import.meta.url), 'utf8');
assert.equal(createHash('sha256').update(source).digest('hex'), 'be92712b4bc18caf4571ec198d995fca330103aac7a0ae1d970e8923603210e1');
const body = source.slice(source.indexOf('\t\tsuper(meta, paramDef, async () => {') + '\t\tsuper(meta, paramDef, async () => {'.length, source.lastIndexOf('\n\t\t});'));
const javascript = ts.transpileModule(`async function read() {${body}\n}`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

/** Literal pinned endpoint callback; chart and repository boundaries are supplied explicitly. */
export function pinnedPublicStats(bindings: {
	notesChart: { getChart(span: string, amount: number, offset: null): Promise<unknown> };
	usersChart: { getChart(span: string, amount: number, offset: null): Promise<unknown> };
	noteReactionsRepository: { count(options: { cache: number }): Promise<number> };
	instancesRepository: { count(options: { cache: number }): Promise<number> };
}): Promise<unknown> {
	return new Function(`${javascript}\nreturn read;`)().call(bindings);
}

const metaSource = source.slice(source.indexOf('export const meta'), source.indexOf('export const paramDef')).replace('export ', '');
export const pinnedStatsMeta: Record<string, unknown> = new Function(`${ts.transpileModule(metaSource, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText}\nreturn meta;`)();
