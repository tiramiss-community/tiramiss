/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Linter } from 'eslint';
import type { Rule } from 'eslint';
import parser from '@typescript-eslint/parser';
import { explain, importVisitor, moduleOf, resolveImport, rules, sourceRoot } from '../../../layer-rules/eslint-plugin.js';
import type { Violation } from '../../../layer-rules/eslint-plugin.js';

type Import = { from: string; to: string; place: string };
type Unit = 'modules' | 'files';
type Registered = { [unit in Unit]?: Record<string, string[]> };

/** Reads every file under `directory`, keyed by its path relative to it. */
export function readSources(directory = sourceRoot): Record<string, string> {
	return Object.fromEntries(globSync('**/*.ts', { cwd: directory }).sort().map(file => (
		[file.split(path.sep).join('/'), readFileSync(path.join(directory, file), 'utf8')]
	)));
}

/** Finds the imports that are part of a cycle, between modules and between files. */
export function checkCycles(sources: Record<string, string>, registered: Registered) {
	const imports = collectImports(sources);
	const between = imports.flatMap(({ from, to, place }) => {
		const [source, target] = [moduleOf(from), moduleOf(to)];
		return source === null || target === null || source === target ? [] : [{ from: source, to: target, place }];
	});
	const results = [
		findCycles('modules', between, registered.modules ?? {}),
		findCycles('files', imports, registered.files ?? {}),
	];
	return { messages: results.flatMap(result => result.messages), violations: results.flatMap(result => result.violations) };
}

// Collecting through ESLint keeps the accepted ways of writing an import, and their targets, the same as in the ESLint checks.
function collectImports(sources: Record<string, string>): Import[] {
	if (Object.keys(sources).length === 0) {
		throw new Error('cycles: ファイルを1つも読めないため、検査できません。');
	}

	const imports: Import[] = [];
	const collector: Rule.RuleModule = {
		create({ sourceCode, filename }) {
			const from = path.relative(sourceRoot, filename).split(path.sep).join('/');
			const placeOf = (node: Rule.Node) => `${from}:${node.loc!.start.line}`;
			return importVisitor(sourceCode, (node: Rule.Node, specifier: string) => {
				const target = resolveImport(sourceRoot, filename, specifier).file;
				// JSON imports nothing, so it cannot be part of a cycle. Any other file that was not read could be.
				if (target === undefined || target.endsWith('.json')) {
					return;
				}
				const to = [target, target.replace(/\.ts$/, '.d.ts')].find(file => Object.hasOwn(sources, file));
				if (to === undefined) {
					throw new Error(`cycles: ${placeOf(node)} が import する \`${target}\` が無いため、検査できません。`);
				}
				imports.push({ from, to, place: placeOf(node) });
			}, (node: Rule.Node) => {
				throw new Error(`cycles: ${placeOf(node)} の読み込み先を調べられません${explain(rules.layers.unresolvedImportRules)}`);
			}) as Rule.RuleListener;
		},
	};

	const linter = new Linter();
	for (const [file, code] of Object.entries(sources)) {
		const broken = linter.verify(code, {
			files: ['**/*.ts'],
			plugins: { cycles: { rules: { collector } } },
			linterOptions: { noInlineConfig: true },
			languageOptions: { parser },
			rules: { 'cycles/collector': 'error' },
		}, { filename: path.join(sourceRoot, file) }).find(message => message.fatal);
		if (broken !== undefined) {
			throw new Error(`cycles: ${file}: ${broken.message}`);
		}
	}
	return imports;
}

function findCycles(unit: Unit, imports: Import[], registered: Record<string, string[]>) {
	const graph = new Map<string, Map<string, string[]>>();
	for (const { from, to, place } of imports) {
		const targets = graph.get(from) ?? new Map<string, string[]>();
		graph.set(from, targets.set(to, [...targets.get(to) ?? [], place]));
	}

	const messages: string[] = [];
	const violations: Violation[] = [];
	for (const component of stronglyConnectedComponents(graph)) {
		const edges = [...component].sort().flatMap(from => [...graph.get(from) ?? []]
			.filter(([to]) => component.has(to))
			.map(([to, places]) => ({ from, to, places, admitted: registered[from]?.includes(to) ?? false })));
		violations.push(...edges.map(({ from, to }) => ({ path: ['cycles', unit, from, to], counted: false })));

		if (edges.some(edge => !edge.admitted)) {
			const [name, numbers] = unit === 'modules' ? ['モジュール', rules.cycles.moduleRules] : ['ファイル', rules.cycles.fileRules];
			messages.push([
				`${name}の間で、import が循環しています。型だけの import でも、循環は作れません${explain(numbers)}`,
				...edges.map(({ from, to, places, admitted }) => `  ${from} → ${to}${admitted ? '（例外に登録済み）' : ''}: ${places.join('、')}`),
			].join('\n'));
		}
	}
	return { messages, violations };
}

/** Tarjan's algorithm. A node alone is a component too, and only an import of itself gives it an edge. */
function stronglyConnectedComponents(graph: Map<string, Map<string, string[]>>) {
	const order = new Map<string, number>();
	const stack: string[] = [];
	const components: Set<string>[] = [];

	const visit = (node: string): number => {
		const index = order.size;
		let lowest = index;
		order.set(node, index);
		stack.push(node);

		for (const next of graph.get(node)?.keys() ?? []) {
			if (!order.has(next)) {
				lowest = Math.min(lowest, visit(next));
			} else if (stack.includes(next)) {
				lowest = Math.min(lowest, order.get(next)!);
			}
		}

		if (lowest === index) {
			components.push(new Set(stack.splice(stack.indexOf(node))));
		}
		return lowest;
	};

	for (const node of graph.keys()) {
		if (!order.has(node)) {
			visit(node);
		}
	}
	return components;
}
