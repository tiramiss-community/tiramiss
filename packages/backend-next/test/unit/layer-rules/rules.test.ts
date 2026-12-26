/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ESLint } from 'eslint';
import { expect, test } from 'vitest';
import layerRules, { rules, sourceRoot } from '../../../layer-rules/eslint-plugin.js';

const packageRoot = path.dirname(sourceRoot);
const documents: Record<string, string> = rules.documents;

/** Collects the strings that look like a rule number, wherever the settings hold them. */
function ruleNumbers(value: unknown): string[] {
	if (typeof value === 'string') {
		return /^\d+\.\d+$/.test(value) ? [value] : [];
	}
	return typeof value === 'object' && value !== null ? Object.values(value).flatMap(ruleNumbers) : [];
}

test('every rule number in the settings exists in the document the messages point to', () => {
	const { documents: _, ...checks } = rules;
	for (const [name, settings] of Object.entries(checks)) {
		expect(ruleNumbers(settings), name).not.toEqual([]);
	}

	const missing = [...new Set(ruleNumbers(checks))].filter(number => {
		const document = documents[number.split('.')[0]!];
		return document === undefined || !readFileSync(path.join(packageRoot, '../..', document), 'utf8').includes(`\n- **${number} `);
	});
	expect(missing).toEqual([]);
});

test('ESLint applies every check to src as an error and keeps the shared import ban', async () => {
	const eslint = new ESLint({ cwd: packageRoot });
	const config = await eslint.calculateConfigForFile(path.join(sourceRoot, 'modules/example.ts')) as { rules: Record<string, unknown[]> };

	expect(Object.keys(layerRules.rules)).toEqual(['layers.allow', 'publicEntry', 'entity', 'bannedPackages', 'connectionMembers', 'clockAndRandom']);
	for (const name of Object.keys(layerRules.rules)) {
		expect(config.rules[`layer-rules/${name}`], name).toEqual([2]);
	}
	expect(config.rules['no-restricted-imports']).toEqual([2, { paths: [{ name: 'punycode' }] }]);
});
