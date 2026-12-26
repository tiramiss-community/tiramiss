/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import path from 'node:path';
import { Linter } from 'eslint';
import parser from '@typescript-eslint/parser';
import ts from 'typescript';
import { createLayerRulesPlugin, sourceRoot } from '../../../layer-rules/eslint-plugin.js';
import type { Violation } from '../../../layer-rules/eslint-plugin.js';

export type Exceptions = { [key: string]: Exceptions | string[] | number };

const linter = new Linter();

/** Lints code as if it were stored at `file`, a path relative to `src`. A test is `../test/…`. */
export function lint(checks: string | string[], file: string, code: string, options: { exceptions?: Exceptions; program?: ts.Program } = {}) {
	const violations: Violation[] = [];
	const plugin = createLayerRulesPlugin({ exceptions: options.exceptions ?? {}, onViolation: violation => violations.push(violation) });
	const messages = linter.verify(code, {
		files: ['**/*.{ts,mjs}'],
		plugins: { 'layer-rules': plugin as never },
		linterOptions: { noInlineConfig: true },
		languageOptions: { parser, parserOptions: options.program === undefined ? {} : { programs: [options.program] } },
		rules: Object.fromEntries([checks].flat().map(check => [`layer-rules/${check}`, 'error'])),
	}, { filename: path.join(sourceRoot, file) });

	// A file ESLint could not parse has no violations, so it must not look like a passing one.
	const broken = messages.find(message => message.fatal);
	if (broken !== undefined) {
		throw new Error(`${file}: ${broken.message}`);
	}
	return { messages: messages.map(message => message.message), violations };
}

/** Type-checks real files under `src` together with `examples`, whose keys are paths relative to `src`. */
export function createProgram(files: string[], examples: Record<string, string> = {}, overrides: ts.CompilerOptions = {}) {
	const packageRoot = path.dirname(sourceRoot);
	const { options: configured } = ts.parseJsonConfigFileContent(
		ts.readConfigFile(path.join(packageRoot, 'tsconfig.json'), ts.sys.readFile).config,
		{ ...ts.sys, readDirectory: () => [] },
		packageRoot,
	);
	const options = { ...configured, ...overrides };
	const contents = new Map(Object.entries(examples).map(([file, code]) => [path.join(sourceRoot, file), code]));
	const host = ts.createCompilerHost(options, true);
	const { fileExists, readFile } = host;
	host.fileExists = file => contents.has(file) || fileExists(file);
	host.readFile = file => contents.get(file) ?? readFile(file);
	return ts.createProgram([...files.map(file => path.join(sourceRoot, file)), ...contents.keys()], options, host);
}

/** Lists registered exceptions that the current violations no longer need, or that hold a different count. */
export function findStaleExceptions(exceptions: Exceptions, violations: Violation[]) {
	const found = new Map<string, number>();
	for (const violation of violations) {
		const key = violation.path.join(' > ');
		found.set(key, (found.get(key) ?? 0) + 1);
	}

	const stale: string[] = [];
	const visit = (value: Exceptions | string[] | number, keys: string[]) => {
		if (typeof value === 'number') {
			const count = found.get(keys.join(' > ')) ?? 0;
			if (value <= 0) {
				stale.push(`${keys.join(' > ')}: registered ${value}, which admits nothing`);
			} else if (count !== value) {
				stale.push(`${keys.join(' > ')}: registered ${value}, found ${count}`);
			}
		} else if (Array.isArray(value)) {
			value.forEach((entry, index) => {
				const key = [...keys, entry].join(' > ');
				if (value.indexOf(entry) !== index) {
					stale.push(`${key}: registered twice`);
				} else if (!found.has(key)) {
					stale.push(`${key}: no such violation`);
				}
			});
		} else {
			for (const [key, child] of Object.entries(value)) {
				visit(child, [...keys, key]);
			}
		}
	};
	visit(exceptions, []);
	return stale;
}
