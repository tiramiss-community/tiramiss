/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { globSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { explain, rules } from '../../layer-rules/eslint-plugin.js';

const packagesRoot = path.resolve(import.meta.dirname, '../../..');
const shownFiles = 5;

/** Asks the compiler which files the build writes, so that this follows the tsconfig of each package. */
function readOutputs(packageRoot: string) {
	const parsed = ts.getParsedCommandLineOfConfigFile(path.join(packageRoot, 'tsconfig.json'), {}, {
		...ts.sys,
		onUnRecoverableConfigFileDiagnostic: diagnostic => {
			throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
		},
	});
	if (parsed?.options.outDir === undefined || parsed.errors.length > 0) {
		throw new Error(`${packageRoot} の tsconfig.json から、ビルドの対象を読めません${explain(rules.builtFreshness.rules)}`);
	}

	const outputs = new Map<string, string>();
	for (const source of parsed.fileNames) {
		for (const output of ts.getOutputFileNames(parsed, source, !ts.sys.useCaseSensitiveFileNames)) {
			outputs.set(path.resolve(output), path.resolve(source));
		}
	}
	if (outputs.size === 0) {
		throw new Error(`${packageRoot} に、ビルドの対象が1つもありません${explain(rules.builtFreshness.rules)}`);
	}
	return { outDir: path.resolve(parsed.options.outDir), outputs };
}

/** Lists what makes the built files of a package differ from what a build would write now. */
export function findStaleBuilt(packageRoot: string): string[] {
	const { outDir, outputs } = readOutputs(packageRoot);
	const built = new Map(globSync('**/*', { cwd: outDir, withFileTypes: true })
		.filter(entry => entry.isFile())
		.map(entry => path.join(entry.parentPath, entry.name))
		.map(file => [file, statSync(file).mtimeMs]));

	const problems: [string, string[]][] = [
		['`src` より古いファイル', [...outputs].filter(([output, source]) => built.has(output) && built.get(output)! < statSync(source).mtimeMs).map(([output]) => output)],
		['対応する `src` が無いファイル', [...built.keys()].filter(file => !outputs.has(file))],
		['まだ作られていないファイル', [...outputs.keys()].filter(output => !built.has(output))],
	];
	return problems.filter(([, files]) => files.length > 0).map(([problem, files]) => {
		const shown = files.slice(0, shownFiles).map(file => path.relative(path.dirname(packageRoot), file));
		return `${problem}: ${files.length}件（${shown.join('、')}${files.length > shownFiles ? ' など' : ''}）`;
	});
}

export function assertFreshBuilt(packageRoots: string[]) {
	const problems = packageRoots.flatMap(findStaleBuilt);
	if (problems.length > 0) {
		throw new Error([
			`\`built\` が、今の \`src\` から作ったものではありません。リポジトリのルートで \`pnpm --filter backend-next... build\` を実行してください${explain(rules.builtFreshness.rules)}`,
			...problems.map(problem => `  ${problem}`),
		].join('\n'));
	}
}

/** Vitest runs this once before the tests of the configurations that name this file in `globalSetup`. */
export default function setup() {
	assertFreshBuilt(['backend-upstream', 'backend-next'].map(name => path.join(packagesRoot, name)));
}
