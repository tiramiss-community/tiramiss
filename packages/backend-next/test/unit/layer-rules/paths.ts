/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { existsSync, globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { explain, sourceRoot } from '../../../layer-rules/eslint-plugin.js';

const packageRoot = path.dirname(sourceRoot);
const repositoryRoot = path.resolve(packageRoot, '../..');

/** Scripts of the usual CI read these files by path. */
export const fixedFiles = [
	'src/platform/database/data-source.ts',
	'test/helpers/notes-list-source-database.mjs',
	'test/helpers/email-fakes.ts',
];

/** Documents that keep the facts of the time they were written, so that their paths are not corrected. */
export const pastRecords = [
	'docs/backend-next/application-foundation-inventory.md',
	'docs/backend-next/coverage-audit.md',
	'docs/backend-next/data-authority.md',
	'docs/backend-next/instance-read-361-readiness.md',
	'docs/backend-next/notification-transaction-lifetime-335.md',
	'docs/backend-next/selected-maintenance-133.md',
	'docs/backend-next/upstream-ledger/porting-136/verification.md',
	'docs/backend-next/upstream-ledger/verification.md',
];

/** It is outside Git, and must not be read. */
const securityNotes = 'docs/backend-next/upstream-findings/security';

const toPosix = (file: string) => file.split(path.sep).join('/');

function readFiles(root: string, patterns: string[], exclude: string[] = []): Record<string, string> {
	const files = globSync(patterns, { cwd: root, exclude: file => exclude.includes(toPosix(file)) });
	return Object.fromEntries(files.map(toPosix).sort().map(file => [file, readFileSync(path.join(root, file), 'utf8')]));
}

export const readDocuments = () => readFiles(repositoryRoot, [
	'packages/backend-next/README.md',
	'packages/backend-next/AGENTS.md',
	'docs/backend-next/**/*.md',
	'docs/superpowers/specs/**/*.md',
], [securityNotes]);

export const readTests = () => readFiles(packageRoot, ['test/**/*.ts', 'test/**/*.mjs']);

const lineOf = (text: string, index: number) => text.slice(0, index).split('\n').length;

function expandBraces(name: string): string[] {
	const [whole, alternatives] = /\{([^{}]*)\}/.exec(name) ?? [];
	return whole === undefined ? [name] : alternatives!.split(',').flatMap(alternative => expandBraces(name.replace(whole, () => alternative)));
}

function exists(name: string) {
	return expandBraces(name).every(file => file.includes('*')
		? globSync(file, { cwd: packageRoot }).length > 0
		: existsSync(path.join(packageRoot, file)));
}

export function checkFixedFiles(files: string[]): string[] {
	if (files.length === 0) {
		return [`動かさないファイルが、1つも挙げられていません${explain(['10.1'])}`];
	}
	return files.filter(file => !exists(file)).map(file => `\`${file}\` は、今のパスから動かせません${explain(['10.1'])}`);
}

/**
 * A path starts at `src` or `test`, also behind `packages/backend-next/` or `../`. The `src` of another package follows its name, and is not matched.
 * `<name>` and `…` are parts to be replaced.
 */
const documentPath = /(?<![\w@.\-/}>])(?:\.{1,2}\/)*(?:packages\/backend-next\/)?((?:src|test)\/(?:[\w@.\-/*…]|\{[^{}\s]*\}|<(?!br\b)[^<>\s]*>)*)/g;

export function checkDocumentPaths(documents: Record<string, string>, records: string[]): string[] {
	const messages = records.filter(file => documents[file] === undefined)
		.map(file => `過去の記録に挙げた \`${file}\` がありません。一覧を直してください${explain(['10.3'])}`);
	let count = 0;

	for (const [file, text] of Object.entries(documents)) {
		if (records.includes(file)) {
			continue;
		}
		for (const match of text.matchAll(documentPath)) {
			const name = match[1]!.replace(/\.+$/, '');
			if (/[<…]/.test(name)) {
				continue;
			}
			count++;
			if (!exists(name)) {
				messages.push(`${file}:${lineOf(text, match.index)}: \`${name}\` が、\`packages/backend-next\` にありません。今のパスに直してください。別のパッケージのファイルは、\`packages/\` から書いてください${explain(['10.3'])}`);
			}
		}
	}
	return count === 0 ? [...messages, `現行の説明から、\`src\`・\`test\` のパスを1つも読めません${explain(['10.3'])}`] : messages;
}

/** The `built` of another package follows its name, and is not matched. */
const builtPath = /(?<![\w@.\-/])(?:(?:\.{1,2}\/)*|[\w@.\-/]*backend-next\/|\$\{[^{}]*\}\/)built\/((?:[\w@.\-/]|\$\{[^{}]*\})+)\.js\b/g;

export function checkBuiltPaths(tests: Record<string, string>): string[] {
	const messages: string[] = [];
	let count = 0;

	for (const [file, text] of Object.entries(tests)) {
		for (const match of text.matchAll(builtPath)) {
			const [fixed, variable] = match[1]!.split('${', 2) as [string, string?];
			const source = variable === undefined ? `src/${fixed}.ts` : path.posix.join('src', fixed.slice(0, fixed.lastIndexOf('/') + 1));
			count++;
			if (!exists(source)) {
				messages.push(`${file}:${lineOf(text, match.index)}: \`${match[0]}\` に対応する \`${source}\` がありません。今のパスに直してください${explain(['10.5'])}`);
			}
		}
	}
	return count === 0 ? [`\`test\` から、\`built\` のパスを1つも読めません${explain(['10.5'])}`] : messages;
}
