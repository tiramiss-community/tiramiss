/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import manifest from '../fixtures/log-thresholds/manifest.json' with { type: 'json' };

/** Exact pinned configuration/threshold code; unrelated output normalization is never invoked. */
export function sourceLogThreshold(configuration: unknown, domain: string, nodeEnv?: string) {
	const bytes = readFileSync(new URL('../fixtures/log-thresholds/LogManager.ts.txt', import.meta.url));
	if (createHash('sha256').update(bytes).digest('hex') !== manifest.sha256) {
		throw Error('Pinned LogManager source drift');
	}
	const source = ts.createSourceFile(manifest.path, bytes.toString(), ts.ScriptTarget.Latest, true);
	const statements = source.statements.filter(node => !ts.isImportDeclaration(node)).map(node => node.getText(source)).join('\n');
	const exports: Record<string, new (backend: object, dependencies: object) => {
		configure(configuration: unknown): void;
		getThreshold(domain: string): string;
	}> = {};
	vm.runInNewContext(ts.transpileModule(statements, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, {
		exports, process: { env: {} }, cluster: {}, envOption: {},
	});
	const manager = new exports.LogManager({}, { getNodeEnv: () => nodeEnv, isVerbose: () => false, isQuiet: () => false });
	manager.configure(configuration);
	return manager.getThreshold(domain);
}
