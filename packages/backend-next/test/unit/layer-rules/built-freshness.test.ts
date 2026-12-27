/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { assertFreshBuilt } from '../../helpers/built-freshness.js';
import acceptance from '../../../vitest.acceptance.config.js';
import integration from '../../../vitest.integration.config.js';
import processes from '../../../vitest.process.config.js';

let root: string;

function write(file: string, seconds: number, content = '') {
	const target = path.join(root, file);
	mkdirSync(path.dirname(target), { recursive: true });
	writeFileSync(target, content);
	utimesSync(target, seconds, seconds);
}

beforeEach(() => {
	root = path.join(mkdtempSync(path.join(tmpdir(), 'built-freshness-')), 'package');
	write('tsconfig.json', 100, JSON.stringify({
		compilerOptions: { target: 'ES2022', module: 'NodeNext', rootDir: '.', outDir: 'built', declaration: true, allowJs: true },
		include: ['src/**/*.ts', 'migration/**/*.js'],
	}));
	write('src/a.ts', 100);
	write('src/types.d.ts', 300);
	write('migration/b.js', 100);
	for (const file of ['src/a.js', 'src/a.d.ts', 'migration/b.js', 'migration/b.d.ts']) {
		write(`built/${file}`, 200);
	}
});

afterEach(() => rmSync(path.dirname(root), { recursive: true, force: true }));

const check = () => assertFreshBuilt([root]);

test('built files newer than their sources pass, and a declaration file needs none', () => {
	expect(check).not.toThrow();
});

test('a built file older than its source fails with the command that builds it again', () => {
	write('src/a.ts', 201);
	expect(check).toThrow([
		'`built` が、今の `src` から作ったものではありません。リポジトリのルートで `pnpm --filter backend-next... build` を実行してください（規約 8.8。`docs/backend-next/layer-rules/08-test.md`）',
		`  \`src\` より古いファイル: 2件（${path.join('package', 'built', 'src', 'a.js')}、${path.join('package', 'built', 'src', 'a.d.ts')}）`,
	].join('\n'));
});

test('a built file without a source fails', () => {
	write(path.join('built', 'src/removed.js'), 200);
	expect(check).toThrow(`対応する \`src\` が無いファイル: 1件（${path.join('package', 'built', 'src', 'removed.js')}）`);
});

test('a source without its built file fails, and so does a package that was never built', () => {
	write('src/added.ts', 100);
	expect(check).toThrow('まだ作られていないファイル: 2件');
	rmSync(path.join(root, 'built'), { recursive: true });
	expect(check).toThrow('まだ作られていないファイル: 6件');
});

test('a package without anything to build fails', () => {
	rmSync(path.join(root, 'src'), { recursive: true });
	rmSync(path.join(root, 'migration'), { recursive: true });
	expect(check).toThrow('8.8');
});

test('the process, integration and acceptance tests start with the check', () => {
	for (const config of [processes, integration, acceptance]) {
		expect(config.test?.globalSetup).toEqual(['test/helpers/built-freshness.ts']);
	}
});
