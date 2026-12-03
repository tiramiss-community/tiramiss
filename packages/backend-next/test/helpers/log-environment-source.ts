/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import envManifest from '../fixtures/log-environment/manifest.json' with { type: 'json' };
import managerManifest from '../fixtures/log-thresholds/manifest.json' with { type: 'json' };

function compile(path: string, manifest: { path: string; sha256: string }) {
	const bytes = readFileSync(new URL(path, import.meta.url));
	if (createHash('sha256').update(bytes).digest('hex') !== manifest.sha256) {
		throw Error('Pinned logging source drift');
	}
	const source = ts.createSourceFile(manifest.path, bytes.toString(), ts.ScriptTarget.Latest, true);
	const statements = source.statements.filter(node => !ts.isImportDeclaration(node)).map(node => node.getText(source)).join('\n');
	return ts.transpileModule(statements, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
}

const environmentCode = compile('../fixtures/log-environment/env.ts.txt', envManifest);
const managerCode = compile('../fixtures/log-thresholds/LogManager.ts.txt', managerManifest);

/** Actual pinned env.ts and LogManager.write; structured normalization is outside this level-selection comparison. */
export function sourceLogLevels(configuration: unknown, domain: string, env: NodeJS.ProcessEnv): string[] {
	const options = { exports: {} as { envOption: { quiet: boolean; verbose: boolean } }, process: { env } };
	vm.runInNewContext(environmentCode, options);
	const output: string[] = [];
	const context = {
		exports: {} as { LogManager: new (backend: object, dependencies: object) => { configure(config: unknown): void; write(input: object): void } },
		process: { env }, cluster: {}, envOption: options.exports.envOption,
		normalizeLogAttributes: (value: unknown) => value, findLegacyLogError: () => undefined,
	};
	vm.runInNewContext(managerCode, context);
	const manager = new context.exports.LogManager({ write: (record: { level: string }) => output.push(record.level) }, {
		now: () => new Date(0), getNodeEnv: () => env.NODE_ENV,
		getProcessInfo: () => ({ processId: 1, isPrimary: true, workerId: null }),
	});
	manager.configure(configuration);
	for (const level of ['debug', 'info', 'warn', 'error']) {
		manager.write({ level, message: level, context: [{ name: domain }] });
	}
	return output;
}
