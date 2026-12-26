/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const readJson = (name) => JSON.parse(readFileSync(path.join(import.meta.dirname, name), 'utf8'));

export const rules = readJson('rules.json');
export const exceptions = readJson('exceptions.json');
export const sourceRoot = path.resolve(import.meta.dirname, '../src');

/**
 * 検査が見つけた、例外の一覧に照らす前の違反。
 *
 * @typedef {object} Violation
 * @property {string[]} path 例外の一覧の中の位置。最後の要素が、登録する値か、件数を持つキー
 * @property {boolean} counted 件数で持つ例外か
 */

const quote = (names) => names.map((name) => `\`${name}\``).join('、');
const literalValue = (node) => {
	if (node?.type === 'Literal') {
		return node.value;
	}
	if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) {
		return node.quasis[0].value.cooked;
	}
	return undefined;
};
const packagePattern = (pattern) => (specifier) => pattern.endsWith('/*')
	? specifier.startsWith(pattern.slice(0, -1))
	: specifier === pattern || specifier.startsWith(`${pattern}/`);

/** src の外のファイルを、それを持つパッケージの名前からの指定に直す。相対パスでパッケージの禁止を避けられないようにする。 */
function packageSpecifierOf(file) {
	for (let directory = path.dirname(file); directory !== path.dirname(directory); directory = path.dirname(directory)) {
		const manifest = path.join(directory, 'package.json');
		if (existsSync(manifest)) {
			const { name } = JSON.parse(readFileSync(manifest, 'utf8'));
			if (name !== undefined) {
				return `${name}/${path.relative(directory, file).split(path.sep).join('/')}`;
			}
		}
	}
	return null;
}

function resolveImport(root, from, specifier) {
	let file;
	if (specifier.startsWith('file:')) {
		file = fileURLToPath(specifier);
	} else if (specifier.startsWith('.') || path.isAbsolute(specifier)) {
		file = path.resolve(path.dirname(from), specifier.replace(/[?#].*$/, ''));
	} else {
		return { package: specifier };
	}

	const relative = path.relative(root, file);
	if (relative.startsWith('..') || path.isAbsolute(relative)) {
		return { package: packageSpecifierOf(file) };
	}
	return { file: relative.split(path.sep).join('/').replace(/\.([cm]?)js$/, '.$1ts') };
}

/** import の書き方を問わず、参照先の文字列を集める。 */
function importVisitor(visit) {
	const visitLiteral = (node, source) => {
		const specifier = literalValue(source);
		if (typeof specifier === 'string') {
			visit(node, specifier);
		}
	};
	return {
		ImportDeclaration: (node) => visitLiteral(node, node.source),
		ExportNamedDeclaration: (node) => visitLiteral(node, node.source),
		ExportAllDeclaration: (node) => visitLiteral(node, node.source),
		ImportExpression: (node) => visitLiteral(node, node.source),
		TSImportType: (node) => visitLiteral(node, node.source ?? node.argument?.literal ?? node.argument),
		TSExternalModuleReference: (node) => visitLiteral(node, node.expression),
		'CallExpression[callee.name="require"]': (node) => visitLiteral(node, node.arguments[0]),
	};
}

const moduleOf = (file) => /^modules\/([^/]+)\//.exec(file)?.[1] ?? null;
const isEntry = (file) => /^modules\/[^/]+\/public\.ts$/.test(file);

/** 型の位置を除き、項目の名前が決まるアクセスのキーを返す。 */
function staticName(node) {
	if (node.computed) {
		const value = literalValue(node.property ?? node.key);
		return typeof value === 'string' ? value : undefined;
	}
	const key = node.property ?? node.key;
	return key.type === 'Identifier' ? key.name : literalValue(key);
}

const packageOfDeclaration = (declaration) => {
	const parts = declaration.getSourceFile().fileName.split('/node_modules/');
	return parts.length === 1 ? null : parts.at(-1).split('/').slice(0, parts.at(-1).startsWith('@') ? 2 : 1).join('/');
};

const connectionTypes = new WeakMap();

/** 接続の宣言を読み込めない program で検査すると、違反が0件に見えるので、失敗させる。 */
function readConnectionTypes(program, packages) {
	const cached = connectionTypes.get(program);
	if (cached !== undefined) {
		return cached;
	}

	const checker = program.getTypeChecker();
	const settings = new Set();
	for (const [name, { settingTypes = [] }] of Object.entries(packages)) {
		const files = program.getSourceFiles().filter((file) => file.fileName.split('/node_modules/').at(-1).startsWith(`${name}/`));
		if (files.length === 0) {
			throw new Error(`connectionMembers: \`${name}\` の型の宣言を読み込めないため、検査できません。`);
		}
		for (const settingType of settingTypes) {
			const symbols = files.flatMap((file) => {
				const symbol = checker.getSymbolAtLocation(file);
				return symbol === undefined ? [] : checker.getExportsOfModule(symbol).filter((candidate) => candidate.name === settingType);
			});
			if (symbols.length === 0) {
				throw new Error(`connectionMembers: \`${name}\` の \`${settingType}\` が見つからないため、検査できません。`);
			}
			for (const symbol of symbols) {
				for (const property of checker.getDeclaredTypeOfSymbol(symbol).getProperties()) {
					property.declarations?.forEach((declaration) => settings.add(declaration));
				}
			}
		}
	}
	const result = { checker, settings };
	connectionTypes.set(program, result);
	return result;
}

/**
 * @param {object} [options]
 * @param {object} [options.exceptions] 例外の一覧。省くと `exceptions.json`
 * @param {(violation: Violation) => void} [options.onViolation] 例外に登録済みのものも含めて、見つけた違反ごとに呼ぶ
 */
export function createLayerRulesPlugin({ exceptions: registered = exceptions, onViolation = () => {} } = {}) {
	const explain = (numbers) => {
		const files = [...new Set(numbers.map((number) => rules.documents[number.split('.')[0]]))];
		return `（規約 ${numbers.join('、')}。${quote(files)}）`;
	};
	const lookup = (keys) => keys.reduce((value, key) => value !== undefined && Object.hasOwn(value, key) ? value[key] : undefined, registered);

	const defineRule = (create) => ({
		meta: { type: 'problem', schema: [] },
		create(context) {
			const relative = path.relative(sourceRoot, context.filename);
			if (relative.startsWith('..') || path.isAbsolute(relative)) {
				return {};
			}
			const file = relative.split(path.sep).join('/');
			const report = (node, keys, message, numbers) => {
				onViolation({ path: keys, counted: false });
				if (!lookup(keys.slice(0, -1))?.includes(keys.at(-1))) {
					context.report({ node, message: `${message}${explain(numbers)}` });
				}
			};
			return create({ context, file, layer: file.split('/')[0], report });
		},
	});

	const layersAllow = defineRule(({ context, file, layer, report }) => importVisitor((node, specifier) => {
		const target = resolveImport(sourceRoot, context.filename, specifier).file;
		const targetLayer = target?.split('/')[0];
		if (target === undefined || targetLayer === layer) {
			return;
		}

		const allow = rules.layers.allow[layer];
		if (allow === undefined) {
			const numbers = [...new Set(Object.values(rules.layers.allow).flatMap((entry) => entry.rules))];
			report(node, ['layers', 'allow', file, target], `\`${layer}\` は層の表に無いので、\`${targetLayer}\` を import できません`, numbers);
		} else if (!allow.layers.includes(targetLayer)) {
			const allowed = allow.layers.length === 0 ? 'どの層も import できません' : `import してよい層は ${quote(allow.layers)} だけです`;
			report(node, ['layers', 'allow', file, target], `\`${layer}\` は \`${targetLayer}\` を import できません。${allowed}`, allow.rules);
		}
	}));

	const publicEntry = defineRule(({ context, file, report }) => {
		const { entryRules, importRules } = rules.publicEntry;
		const module = moduleOf(file);
		return {
			Program(node) {
				if (module === null) {
					return;
				}
				if (/-public\.ts$/.test(file)) {
					report(node, ['publicEntry', 'otherEntries', file], `モジュールの入口は \`public.ts\` の1つだけです。\`${path.basename(file)}\` を作れません`, entryRules);
				}
				if (!isEntry(file) && !existsSync(path.join(sourceRoot, 'modules', module, 'public.ts'))) {
					report(node, ['publicEntry', 'missingEntries', module], `\`modules/${module}\` に、入口の \`public.ts\` がありません`, entryRules);
				}
				if (isEntry(file)) {
					const implementation = node.body.find((statement) => statement.type !== 'ExportNamedDeclaration' || statement.source === null);
					if (implementation !== undefined) {
						report(implementation, ['publicEntry', 'entriesWithImplementation', module], '`public.ts` は、`export { … } from` で外に出す名前を並べるだけにし、実装を書けません', entryRules);
					}
				}
			},
			...importVisitor((node, specifier) => {
				const target = resolveImport(sourceRoot, context.filename, specifier).file;
				if (target === undefined || !target.startsWith('modules/')) {
					return;
				}
				if (module === null || moduleOf(target) !== module) {
					if (!isEntry(target)) {
						report(node, ['publicEntry', 'internalImports', file, target], `モジュールの外からは \`public.ts\` だけを import できます。\`${target}\` を import できません`, importRules);
					}
				} else if (isEntry(target)) {
					report(node, ['publicEntry', 'ownEntryImports', file], 'モジュールの中のファイルは、自分の `public.ts` を import できません', importRules);
				}
			}),
		};
	});

	const packageVisitor = (context, visit) => importVisitor((node, specifier) => {
		const name = resolveImport(sourceRoot, context.filename, specifier).package;
		if (typeof name === 'string') {
			visit(node, name);
		}
	});

	const entity = defineRule(({ context, file, layer, report }) => {
		const { packages, allowedDirectory, rules: numbers } = rules.entity;
		if (file.startsWith(`${allowedDirectory}/`)) {
			return {};
		}
		return packageVisitor(context, (node, name) => {
			const matched = packages.find((pattern) => packagePattern(pattern)(name));
			if (matched !== undefined) {
				report(node, ['entity', file, matched], `Entity と \`typeorm\` を import できるのは \`${allowedDirectory}\` だけです。\`${matched}\` を import できません`, numbers[layer] ?? numbers.default);
			}
		});
	});

	const bannedPackages = defineRule(({ context, file, layer, report }) => {
		const banned = rules.bannedPackages[layer];
		return banned === undefined ? {} : packageVisitor(context, (node, name) => {
			for (const { packages, rules: numbers } of banned) {
				const matched = packages.find((pattern) => packagePattern(pattern)(name));
				if (matched !== undefined) {
					report(node, ['bannedPackages', file, matched], `\`${layer}\` は \`${matched}\` を import できません`, numbers);
				}
			}
		});
	});

	const connectionMembers = defineRule(({ context, file, layer }) => {
		if (layer !== rules.connectionMembers.layer) {
			return {};
		}
		const { packages } = rules.connectionMembers;
		const { program, esTreeNodeToTSNodeMap } = context.sourceCode.parserServices ?? {};
		if (!program || !esTreeNodeToTSNodeMap) {
			throw new Error('connectionMembers: 型の情報を読めないため、検査できません。');
		}
		const { checker, settings } = readConnectionTypes(program, packages);
		const references = new Map();

		const typeOf = (node) => checker.getTypeAtLocation(esTreeNodeToTSNodeMap.get(node));
		const propertyOf = (type, name) => checker.getPropertyOfType(checker.getApparentType(checker.getNonNullableType(type)), name);
		const elementType = (type, index) => {
			const property = index === undefined ? undefined : checker.getPropertyOfType(type, String(index));
			return property === undefined ? checker.getIndexTypeOfType(type, 1) : checker.getTypeOfSymbol(property);
		};

		const collect = (node, type, names) => {
			for (const name of names) {
				const declarations = propertyOf(type, name)?.declarations ?? [];
				const used = Object.keys(packages).find((candidate) => declarations.some((declaration) => (
					packageOfDeclaration(declaration) === candidate
					&& !settings.has(declaration)
					&& !packages[candidate].allowedMembers?.some((allowed) => allowed.member === name && allowed.type === declaration.parent.name?.text)
				)));
				if (used !== undefined) {
					const key = JSON.stringify([used, name]);
					references.set(key, [...references.get(key) ?? [], node]);
				}
			}
		};
		const namesOf = (node) => {
			const name = staticName(node);
			if (name !== undefined || !node.computed) {
				return name === undefined ? [] : [name];
			}
			const type = typeOf(node.property ?? node.key);
			return (type.isUnion() ? type.types : [type]).filter((part) => part.isStringLiteral()).map((part) => part.value);
		};

		// 代入の分割代入は、TypeScript の木ではオブジェクトリテラルで、型検査器が元の値の型を返さないので、親からたどる。
		const patternType = (node) => {
			const { parent } = node;
			switch (parent.type) {
				case 'AssignmentExpression':
					return typeOf(parent.right);
				case 'AssignmentPattern':
					return patternType(parent);
				case 'ForOfStatement':
					return elementType(typeOf(parent.right));
				case 'ArrayPattern': {
					const type = patternType(parent);
					return type && elementType(type, parent.elements.indexOf(node));
				}
				case 'Property': {
					const type = patternType(parent.parent);
					const property = type && namesOf(parent).map((name) => propertyOf(type, name)).find((candidate) => candidate !== undefined);
					return property && checker.getTypeOfSymbol(property);
				}
				default:
					return undefined;
			}
		};

		return {
			MemberExpression(node) {
				collect(node.property, typeOf(node.object), namesOf(node));
			},
			ObjectPattern(node) {
				const isBinding = esTreeNodeToTSNodeMap.get(node).elements !== undefined;
				const type = isBinding ? typeOf(node) : patternType(node);
				if (type === undefined) {
					return;
				}
				for (const property of node.properties) {
					if (property.type === 'Property') {
						collect(property.key, type, namesOf(property));
					}
				}
			},
			'Program:exit'() {
				for (const [key, nodes] of references) {
					const [name, member] = JSON.parse(key);
					const keys = ['connectionMembers', file, name, member];
					nodes.forEach(() => onViolation({ path: keys, counted: true }));

					const allowed = lookup(keys) ?? 0;
					if (nodes.length <= allowed) {
						continue;
					}
					const count = allowed === 0 ? '' : `。例外の一覧の登録は${allowed}件で、今は${nodes.length}件です`;
					for (const node of nodes) {
						context.report({ node, message: `\`${layer}\` は、接続を渡すだけにします。\`${name}\` が宣言した \`${member}\` を参照できません${count}${explain(packages[name].rules)}` });
					}
				}
			},
		};
	});

	const clockAndRandom = defineRule(({ context, layer }) => {
		const { calls, constructorsWithoutArguments, rules: numbers } = rules.clockAndRandom;
		if (layer !== rules.clockAndRandom.layer) {
			return {};
		}
		const unwrap = (node) => ['ChainExpression', 'TSNonNullExpression', 'TSAsExpression', 'TSSatisfiesExpression'].includes(node.type) ? unwrap(node.expression) : node;
		const globalName = (expression) => {
			const node = unwrap(expression);
			if (node.type === 'Identifier') {
				return context.sourceCode.isGlobalReference(node) ? node.name : undefined;
			}
			if (node.type === 'MemberExpression') {
				const object = globalName(node.object);
				const name = staticName(node);
				return object === undefined || name === undefined ? undefined : object === 'globalThis' ? name : `${object}.${name}`;
			}
			return undefined;
		};
		const reportCall = (node, call) => context.report({ node, message: `\`${layer}\` は、現在時刻と乱数を自分で読めません。\`${call}\` を呼べません${explain(numbers)}` });
		return {
			CallExpression(node) {
				const name = globalName(node.callee);
				if (calls.includes(name)) {
					reportCall(node, `${name}()`);
				}
			},
			NewExpression(node) {
				const name = globalName(node.callee);
				if (node.arguments.length === 0 && constructorsWithoutArguments.includes(name)) {
					reportCall(node, `new ${name}()`);
				}
			},
		};
	});

	return {
		meta: { name: 'layer-rules' },
		rules: {
			'layers.allow': layersAllow,
			publicEntry,
			entity,
			bannedPackages,
			connectionMembers,
			clockAndRandom,
		},
	};
}

export default createLayerRulesPlugin();
