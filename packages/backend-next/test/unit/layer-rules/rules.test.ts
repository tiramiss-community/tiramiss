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

/** Lists what is wrong with the rule numbers of the settings, which are held in fields whose name ends with `rules`. */
function findBrokenNumbers(settings: unknown, name = ''): string[] {
	if (typeof settings !== 'object' || settings === null) {
		return [];
	}
	return Object.entries(settings).flatMap(([key, value]) => {
		const field = `${name}.${key}`;
		return /rules$/i.test(key) ? checkNumbers(value, field) : findBrokenNumbers(value, field);
	});
}

function checkNumbers(value: unknown, field: string): string[] {
	if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
		return Object.entries(value).flatMap(([key, child]) => checkNumbers(child, `${field}.${key}`));
	}
	if (!Array.isArray(value) || value.length === 0) {
		return [`${field}: no number`];
	}
	return value.filter(number => !exists(number)).map(number => `${field}: ${number}`);
}

function exists(number: unknown) {
	if (typeof number !== 'string' || !/^\d+\.\d+$/.test(number)) {
		return false;
	}
	const document = documents[number.split('.')[0]!];
	return document !== undefined && readFileSync(path.join(packageRoot, '../..', document), 'utf8').includes(`\n- **${number} `);
}

test('every rule number in the settings exists in the document the messages point to', () => {
	const { documents: _, ...checks } = rules;
	for (const [name, settings] of Object.entries(checks)) {
		expect(JSON.stringify(settings), name).toMatch(/rules":/i);
	}
	expect(findBrokenNumbers(checks)).toEqual([]);
});

test('an empty list, a malformed number and an unknown number are broken', () => {
	expect(findBrokenNumbers({
		publicEntry: { entryRules: ['5.19x'], importRules: ['5.20'] },
		entity: { rules: { composition: [], default: ['6.1', '6.999'] } },
		clockAndRandom: { rules: '5.12' },
		bannedPackages: { http: [{ packages: ['pg'], rules: ['99.1', 4.14] }] },
	})).toEqual([
		'.publicEntry.entryRules: 5.19x',
		'.entity.rules.composition: no number',
		'.entity.rules.default: 6.999',
		'.clockAndRandom.rules: no number',
		'.bannedPackages.http.0.rules: 99.1',
		'.bannedPackages.http.0.rules: 4.14',
	]);
});

test('ESLint applies every check to src as an error and keeps the shared import ban', async () => {
	const eslint = new ESLint({ cwd: packageRoot });
	const config = await eslint.calculateConfigForFile(path.join(sourceRoot, 'modules/example.ts')) as { rules: Record<string, unknown[]> };

	expect(Object.keys(layerRules.rules)).toEqual(['layers.allow', 'publicEntry', 'moduleDirections', 'leafModules', 'entity', 'bannedPackages', 'connectionMembers', 'clockAndRandom', 'returningRows', 'testImports', 'mockPaths']);
	for (const name of Object.keys(layerRules.rules)) {
		expect(config.rules[`layer-rules/${name}`], name).toEqual([2]);
	}
	expect(config.rules['no-restricted-imports']).toEqual([2, { paths: [{ name: 'punycode' }] }]);
});

test.each(['unit/example.test.ts', 'integration/example.test.ts', 'helpers/example.ts', 'helpers/example.mjs', 'fixtures/nested/example.mjs'])('ESLint applies the checks of test to test/%s as errors', async file => {
	const eslint = new ESLint({ cwd: packageRoot });
	const config = await eslint.calculateConfigForFile(path.join(packageRoot, 'test', file)) as { rules: Record<string, unknown[]> };

	expect(config.rules['layer-rules/testImports']).toEqual([2]);
	expect(config.rules['layer-rules/mockPaths']).toEqual([2]);
});

test('ESLint reports a module internal imported by an .mjs helper', async () => {
	const eslint = new ESLint({ cwd: packageRoot });
	const [result] = await eslint.lintText('await import(\'../../src/modules/role/model.js\');\nawait import(\'../../src/modules/role/public.js\');\n', { filePath: path.join(packageRoot, 'test/helpers/example.mjs') });

	expect(result!.messages.map(({ ruleId, line }) => [ruleId, line])).toEqual([['layer-rules/testImports', 1]]);
});

test('ESLint accepts an .mjs helper that loads allowed files through constants', async () => {
	const eslint = new ESLint({ cwd: packageRoot });
	const code = 'const entry = \'../../src/modules/role/public.js\';\nconst built = \'../../built/platform/logger.js\';\nawait import(entry);\nawait import(built);\n';
	const [result] = await eslint.lintText(code, { filePath: path.join(packageRoot, 'test/helpers/example.mjs') });

	expect(result!.messages).toEqual([]);
});
