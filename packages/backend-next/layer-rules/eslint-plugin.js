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
const testRoot = path.resolve(import.meta.dirname, '../test');

/**
 * 検査が見つけた、例外の一覧に照らす前の違反。
 *
 * @typedef {object} Violation
 * @property {string[]} path 例外の一覧の中の位置。最後の要素が、登録する値か、件数を持つキー
 * @property {boolean} counted 件数で持つ例外か
 */

const quote = (names) => names.map((name) => `\`${name}\``).join('、');

/** 違反のメッセージの末尾に付ける、決まりの番号と文書のパス。 */
export const explain = (numbers) => {
	const files = [...new Set(numbers.map((number) => rules.documents[number.split('.')[0]]))];
	return `（規約 ${numbers.join('、')}。${quote(files)}）`;
};

const isFunction = (node) => ['ArrowFunctionExpression', 'FunctionDeclaration', 'FunctionExpression'].includes(node?.type);

const contains = (outer, node) => outer.range[0] <= node.range[0] && node.range[1] <= outer.range[1];
/** 関数の呼び出しを、戻り値から中へたどる深さ。呼び出しが枝分かれすると、道筋が増え続ける。 */
const deepestCalls = 5;

const typeAssertions = ['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'TSTypeAssertion'];

/** 値を変えない、型アサーションと `?.` の包みを取り除く。 */
const unwrap = (node) => node?.type === 'ChainExpression' || typeAssertions.includes(node?.type) ? unwrap(node.expression) : node;

/** 値の識別子が指す変数を返す。ファイルの中に宣言が無ければ、グローバルの名前なので undefined を返す。型だけの宣言は、同じ名前のグローバルの値を隠さない。 */
function variableOf(node, sourceCode) {
	let scope = sourceCode.getScope(node);
	while (scope !== null && !scope.set.get(node.name)?.isValueVariable) {
		scope = scope.upper;
	}
	return scope?.set.get(node.name);
}

/** 値の識別子を宣言した箇所を返す。 */
const definitionOf = (node, sourceCode) => variableOf(node, sourceCode)?.defs.find((definition) => definition.isVariableDefinition);

/** 同じファイルの中だけで決まる文字列を求める。`const` は初期値までをたどり、関数の戻り値や連結は追わない。 */
function staticString(expression, sourceCode, visited = new Set()) {
	const node = unwrap(expression);
	if (node?.type === 'Literal') {
		return typeof node.value === 'string' ? node.value : undefined;
	}
	if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) {
		return node.quasis[0].value.cooked;
	}
	if (node?.type === 'Identifier') {
		const definition = definitionOf(node, sourceCode);
		if (definition?.type === 'Variable' && definition.parent.kind === 'const' && definition.node.id.type === 'Identifier' && !visited.has(definition.node)) {
			return staticString(definition.node.init, sourceCode, visited.add(definition.node));
		}
	}
	return undefined;
}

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

export function resolveImport(root, from, specifier) {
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
	const target = relative.split(path.sep).join('/');
	// `require` は拡張子を省ける。
	return { file: path.extname(target) === '' ? `${target}.ts` : target.replace(/\.([cm]?)js$/, '.$1ts') };
}

/** 別名で import した識別子なら、import した元の名前を返す。 */
function importedName(node, sourceCode) {
	const declaration = node?.type === 'Identifier' ? definitionOf(node, sourceCode)?.node : undefined;
	return declaration?.type === 'ImportSpecifier' ? declaration.imported.name ?? declaration.imported.value : undefined;
}

/** `createRequire` の呼び出しなら、その式を返す。 */
function createRequireCall(expression, sourceCode) {
	const node = unwrap(expression);
	const callee = node?.type === 'CallExpression' ? unwrap(node.callee) : undefined;
	return [callee?.name ?? callee?.property?.name, importedName(callee, sourceCode)].includes('createRequire') ? node : undefined;
}

/** 呼び出す関数が、差し替えるファイルを受け取る Vitest の関数なら、その名前を返す。`vitest` は、`vi` と同じものの別の名前。 */
function vitestMockName(expression, sourceCode) {
	const callee = unwrap(expression);
	const name = callee.type === 'MemberExpression' ? staticName(callee, sourceCode) : undefined;
	if (!rules.mockPaths.functions.includes(name)) {
		return undefined;
	}
	const object = unwrap(callee.object);
	const names = object.type === 'MemberExpression' ? [staticName(object, sourceCode)] : [object.name, importedName(object, sourceCode)];
	return names.some((owner) => ['vi', 'vitest'].includes(owner)) ? name : undefined;
}

/** 呼び出す関数を作った `createRequire` の呼び出しを返す。別の名前で受けたものも含む。 */
function createRequireOf(expression, sourceCode) {
	const callee = unwrap(expression);
	if (callee.type !== 'Identifier') {
		return createRequireCall(callee, sourceCode);
	}
	const declaration = definitionOf(callee, sourceCode)?.node;
	return declaration?.id?.type === 'Identifier' ? createRequireCall(declaration.init, sourceCode) : undefined;
}

/** `createRequire` の基準が、今のファイルか。 */
function isOwnFile(expression) {
	const node = unwrap(expression);
	return node?.type === 'MemberExpression' && node.object.type === 'MetaProperty' && ['url', 'filename'].includes(node.property.name);
}

/**
 * import の書き方を問わず、参照先の文字列を集める。値が決まらない指定は、`visitUnknown` に渡す。
 *
 * @param {(node: any) => void} [visitUnknown]
 */
export function importVisitor(sourceCode, visit, visitUnknown = () => {}) {
	const visitLiteral = (node, source) => {
		const specifier = staticString(source, sourceCode);
		if (specifier !== undefined) {
			visit(node, specifier);
		} else if (source) {
			visitUnknown(node);
		}
	};
	return {
		ImportDeclaration: (node) => visitLiteral(node, node.source),
		ExportNamedDeclaration: (node) => visitLiteral(node, node.source),
		ExportAllDeclaration: (node) => visitLiteral(node, node.source),
		ImportExpression: (node) => visitLiteral(node, node.source),
		TSImportType: (node) => visitLiteral(node, node.source ?? node.argument?.literal ?? node.argument),
		TSExternalModuleReference: (node) => visitLiteral(node, node.expression),
		CallExpression(node) {
			const created = createRequireOf(node.callee, sourceCode);
			if (created === undefined && unwrap(node.callee).name !== 'require') {
				return;
			}
			const [source] = node.arguments;
			if (created !== undefined && !isOwnFile(created.arguments[0]) && staticString(source, sourceCode)?.startsWith('.')) {
				visitUnknown(node);
			} else {
				visitLiteral(node, source);
			}
		},
	};
}

export const moduleOf = (file) => /^modules\/([^/]+)\//.exec(file)?.[1] ?? null;
const isEntry = (file) => /^modules\/[^/]+\/public\.ts$/.test(file);

/** 項目へのアクセスと、分割代入の項目から、名前を求める。 */
function staticName(node, sourceCode) {
	const key = node.property ?? node.key;
	if (node.computed) {
		return staticString(key, sourceCode);
	}
	return key.type === 'Literal' ? String(key.value) : key.name;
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

const returningProperties = new WeakMap();

/** TypeORM の結果のクラスが宣言した `raw` を集める。1つでも見つからないと、違反が0件に見えるので、失敗させる。 */
function readReturningProperties(program, results) {
	const cached = returningProperties.get(program);
	if (cached !== undefined) {
		return cached;
	}

	const properties = new Set();
	const missing = new Set(results);
	for (const file of program.getSourceFiles()) {
		if (packageOfDeclaration({ getSourceFile: () => file }) !== 'typeorm') {
			continue;
		}
		for (const statement of file.statements) {
			const raw = results.includes(statement.name?.text) ? statement.members?.find((member) => member.name?.text === 'raw') : undefined;
			if (raw !== undefined) {
				properties.add(raw);
				missing.delete(statement.name.text);
			}
		}
	}
	if (missing.size > 0) {
		throw new Error(`returningRows: \`typeorm\` の ${quote([...missing])} の \`raw\` の宣言を読み込めないため、検査できません。`);
	}
	returningProperties.set(program, properties);
	return properties;
}

/** 値をたどるときに区別する、配列の位置の上限。`[, ...list] = list` では、たどるたびに位置が増える。 */
export const lastPosition = 9;

/** 配列から、同じ行を取り出すメソッド。 */
export const rowMethods = ['at', 'filter', 'find', 'findLast', 'pop', 'reverse', 'shift', 'slice', 'sort', 'toReversed', 'toSorted'];

/**
 * コールバックが行を受け取るメソッドと、行の引数の位置。
 * @type {Record<string, number[]>}
 */
export const rowParameters = {
	every: [0], filter: [0], find: [0], findIndex: [0], findLast: [0], findLastIndex: [0], flatMap: [0], forEach: [0], map: [0],
	reduce: [1], reduceRight: [1], some: [0], sort: [0, 1], toSorted: [0, 1],
};

/**
 * @param {object} [options]
 * @param {object} [options.exceptions] 例外の一覧。省くと `exceptions.json`
 * @param {(violation: Violation) => void} [options.onViolation] 例外に登録済みのものも含めて、見つけた違反ごとに呼ぶ
 */
export function createLayerRulesPlugin({ exceptions: registered = exceptions, onViolation = () => {} } = {}) {
	const lookup = (keys) => keys.reduce((value, key) => value !== undefined && Object.hasOwn(value, key) ? value[key] : undefined, registered);

	const defineRule = (create, root = sourceRoot) => ({
		meta: { type: 'problem', schema: [] },
		create(context) {
			const relative = path.relative(root, context.filename);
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
			const reportCounted = (nodes, keys, message, numbers) => {
				nodes.forEach(() => onViolation({ path: keys, counted: true }));

				const allowed = lookup(keys) ?? 0;
				if (nodes.length <= allowed) {
					return;
				}
				const count = allowed === 0 ? '' : `。例外の一覧の登録は${allowed}件で、今は${nodes.length}件です`;
				for (const node of nodes) {
					context.report({ node, message: `${message}${count}${explain(numbers)}` });
				}
			};
			return create({ context, file, layer: file.split('/')[0], report, reportCounted });
		},
	});

	const reportUnresolved = (context, node) => context.report({ node, message: `読み込み先を調べられません。文字列で書き、\`createRequire\` には \`import.meta.url\` を渡してください${explain(rules.layers.unresolvedImportRules)}` });

	const layersAllow = defineRule(({ context, file, layer, report }) => {
		const allow = rules.layers.allow[layer];
		const numbers = allow?.rules ?? [...new Set(Object.values(rules.layers.allow).flatMap((entry) => entry.rules))];
		return importVisitor(context.sourceCode, (node, specifier) => {
			const target = resolveImport(sourceRoot, context.filename, specifier).file;
			const targetLayer = target?.split('/')[0];
			if (target === undefined || targetLayer === layer) {
				return;
			}

			if (allow === undefined) {
				report(node, ['layers', 'allow', file, target], `\`${layer}\` は層の表に無いので、\`${targetLayer}\` を import できません`, numbers);
			} else if (!allow.layers.includes(targetLayer)) {
				const allowed = allow.layers.length === 0 ? 'どの層も import できません' : `import してよい層は ${quote(allow.layers)} だけです`;
				report(node, ['layers', 'allow', file, target], `\`${layer}\` は \`${targetLayer}\` を import できません。${allowed}`, numbers);
			}
		}, (node) => {
			// ほかの検査も同じ指定を調べられないが、1か所に同じエラーを重ねないため、ここだけで知らせる。
			reportUnresolved(context, node);
		});
	});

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
			...importVisitor(context.sourceCode, (node, specifier) => {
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

	const moduleDirections = defineRule(({ context, file, report }) => {
		const { forbidden, rules: numbers } = rules.moduleDirections;
		const module = moduleOf(file);
		const targets = forbidden[module];
		if (targets === undefined) {
			return {};
		}
		return importVisitor(context.sourceCode, (node, specifier) => {
			const target = resolveImport(sourceRoot, context.filename, specifier).file;
			const targetModule = target === undefined ? null : moduleOf(target);
			if (targets.includes(targetModule)) {
				report(node, ['moduleDirections', file, target], `\`${module}\` は \`${targetModule}\` を、型だけでも、\`public.ts\` を通しても import できません`, numbers);
			}
		});
	});

	const leafModules = defineRule(({ context, file }) => {
		const { modules, rules: numbers } = rules.leafModules;
		const module = moduleOf(file);
		if (!modules.includes(module)) {
			return {};
		}
		return importVisitor(context.sourceCode, (node, specifier) => {
			const target = resolveImport(sourceRoot, context.filename, specifier).file;
			if (target === undefined || moduleOf(target) !== module) {
				context.report({ node, message: `葉のモジュール \`${module}\` は、自分の外を、型だけでも import できません。\`${target ?? specifier}\` を import できません${explain(numbers)}` });
			}
		});
	});

	const packageVisitor = (context, visit) => importVisitor(context.sourceCode, (node, specifier) => {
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

	const connectionMembers = defineRule(({ context, file, layer, reportCounted }) => {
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
		const parts = (type) => {
			const apparent = checker.getApparentType(checker.getNonNullableType(type));
			return apparent.isUnion() ? apparent.types : [apparent];
		};
		const isAny = (type) => checker.typeToString(type) === 'any';

		// 型が決まらないときは null を返す。
		const combine = (types, map) => {
			const mapped = types.map(map);
			return mapped.includes(null) ? null : mapped.flat();
		};
		const memberTypes = (types, names) => types && combine(types.flatMap(parts), (type) => {
			if (isAny(type)) {
				return [type];
			}
			if (names.length === 0) {
				const indexed = checker.getIndexInfosOfType(type).map((info) => info.type);
				return indexed.length === 0 ? null : indexed;
			}
			return combine(names, (name) => {
				const property = propertyOf(type, name);
				const member = property === undefined ? checker.getIndexInfosOfType(type)[0]?.type : checker.getTypeOfSymbol(property);
				return member === undefined ? null : [member];
			});
		});
		const returnTypes = (type, matches) => {
			const property = checker.getPropertiesOfType(type).find((candidate) => matches(String(candidate.escapedName)));
			return property === undefined ? [] : checker.getTypeOfSymbol(property).getCallSignatures().map((signature) => signature.getReturnType());
		};
		const iteratedTypes = (type) => {
			// 終わりの結果（done: true）の値は、分割代入に渡らない。
			const values = returnTypes(type, (name) => /^__@(?:iterator|asyncIterator)@/.test(name))
				.flatMap((iterator) => returnTypes(iterator, (name) => name === 'next'))
				.flatMap((result) => parts(checker.getAwaitedType(result) ?? result))
				.filter((result) => {
					const done = propertyOf(result, 'done');
					return done === undefined || checker.typeToString(checker.getTypeOfSymbol(done)) !== 'true';
				})
				.map((result) => propertyOf(result, 'value'));
			return values.length === 0 || values.includes(undefined) ? null : values.map((value) => checker.getTypeOfSymbol(value));
		};
		const elementTypes = (types, index) => types && combine(types.flatMap(parts), (type) => {
			if (isAny(type)) {
				return [type];
			}
			const property = index === undefined ? undefined : propertyOf(type, String(index));
			const element = property === undefined ? checker.getIndexInfosOfType(type)[0]?.type : checker.getTypeOfSymbol(property);
			return element === undefined ? iteratedTypes(type) : [element];
		});

		const collect = (node, types, names) => {
			for (const name of names) {
				const declarations = types.flatMap((type) => propertyOf(type, name)?.declarations ?? []);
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
			const name = staticName(node, context.sourceCode);
			if (name !== undefined) {
				return [name];
			}
			const type = typeOf(node.property ?? node.key);
			const constraint = checker.getBaseConstraintOfType(type) ?? type;
			return (constraint.isUnion() ? constraint.types : [constraint])
				.filter((part) => part.isStringLiteral() || part.isNumberLiteral())
				.map((part) => String(part.value));
		};

		// 代入の分割代入は、TypeScript の木ではオブジェクトリテラルで、型検査器が元の値の型を返さないので、親からたどる。
		const patternTypes = (node) => {
			const { parent } = node;
			switch (parent.type) {
				case 'AssignmentExpression':
					return [typeOf(parent.right)];
				case 'AssignmentPattern': {
					const types = patternTypes(parent);
					return types && [...types, typeOf(parent.right)];
				}
				case 'ForOfStatement': {
					const types = elementTypes([typeOf(parent.right)]);
					return types && (parent.await ? types.map((type) => checker.getAwaitedType(type) ?? type) : types);
				}
				case 'ArrayPattern':
					return elementTypes(patternTypes(parent), parent.elements.indexOf(node));
				case 'Property':
					return memberTypes(patternTypes(parent.parent), namesOf(parent));
				default:
					return null;
			}
		};

		return {
			MemberExpression(node) {
				collect(node.property, [typeOf(node.object)], namesOf(node));
			},
			ObjectPattern(node) {
				const isBinding = esTreeNodeToTSNodeMap.get(node).elements !== undefined;
				const types = isBinding ? [typeOf(node)] : patternTypes(node);
				if (types === null) {
					const numbers = Object.values(packages).flatMap((entry) => entry.rules);
					context.report({ node, message: `分割代入の元の値の型を読めないため、接続の項目を検査できません。値を変数に受けてから分割してください${explain(numbers)}` });
					return;
				}
				for (const property of node.properties) {
					if (property.type === 'Property') {
						collect(property.key, types, namesOf(property));
					}
				}
			},
			'Program:exit'() {
				for (const [key, nodes] of references) {
					const [name, member] = JSON.parse(key);
					reportCounted(nodes, ['connectionMembers', file, name, member], `\`${layer}\` は、接続を渡すだけにします。\`${name}\` が宣言した \`${member}\` を参照できません`, packages[name].rules);
				}
			},
		};
	});

	const clockAndRandom = defineRule(({ context, layer }) => {
		const { calls, constructorsWithoutArguments, rules: numbers } = rules.clockAndRandom;
		if (layer !== rules.clockAndRandom.layer) {
			return {};
		}
		const globalName = (expression) => {
			const node = unwrap(expression);
			if (node.type === 'Identifier') {
				return definitionOf(node, context.sourceCode) === undefined ? node.name : undefined;
			}
			if (node.type === 'MemberExpression') {
				const object = globalName(node.object);
				const name = staticName(node, context.sourceCode);
				return object === undefined || name === undefined ? undefined : ['globalThis', 'global'].includes(object) ? name : `${object}.${name}`;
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

	const returningRows = defineRule(({ context, file, reportCounted }) => {
		const { directory, results, rules: numbers } = rules.returningRows;
		if (!file.startsWith(`${directory}/`)) {
			return {};
		}
		const { program, esTreeNodeToTSNodeMap } = context.sourceCode.parserServices ?? {};
		if (!program || !esTreeNodeToTSNodeMap) {
			throw new Error('returningRows: 型の情報を読めないため、検査できません。');
		}
		const properties = readReturningProperties(program, results);
		const checker = program.getTypeChecker();
		const violations = new Set();

		const typeOf = (node) => checker.getTypeAtLocation(esTreeNodeToTSNodeMap.get(node));
		const awaited = (type) => checker.getAwaitedType(type) ?? type;
		const isRaw = (type, name) => name === 'raw' && checker.getPropertyOfType(checker.getNonNullableType(type), name)?.declarations?.some((declaration) => properties.has(declaration)) === true;

		/** 標準ライブラリのメソッドの呼び出しか。`raw` は any で宣言が決まらないので、ほかの宣言に決まったときだけ外す。 */
		const isStandardCall = (call) => {
			const declaration = checker.getResolvedSignature(esTreeNodeToTSNodeMap.get(call))?.declaration;
			return declaration === undefined || program.isSourceFileDefaultLibrary(declaration.getSourceFile());
		};
		const isResult = (node) => isRaw(awaited(typeOf(node)), 'raw');
		const withoutCast = (node) => {
			const inner = unwrap(node);
			return inner?.type === 'AwaitExpression' ? withoutCast(inner.argument) : inner;
		};
		/** `{ raw: unknown[] }` のように `raw` の型を緩めた値が、更新の結果か。型を付け直した変数の初期値までを見る。 */
		const holdsResult = (node) => {
			const value = withoutCast(node);
			const definition = value.type === 'Identifier' ? definitionOf(value, context.sourceCode) : undefined;
			const initial = definition?.type === 'Variable' && definition.node.id.type === 'Identifier' ? withoutCast(definition.node.init) : undefined;
			return isResult(value) || (initial != null && isResult(initial));
		};

		/** 行の列を書いていない型か。`any` や `unknown` の行を渡しても、業務の型には見えない。 */
		const isLoose = (type, visited = new Set()) => {
			// 自分自身を指す型。ほかの部分に列が無ければ、列を書いていない。
			if (visited.has(type)) {
				return true;
			}
			visited.add(type);
			if (type.isUnion()) {
				return type.types.every((part) => isLoose(part, visited));
			}
			if (['any', 'unknown', 'null', 'undefined', 'void', '{}', 'object'].includes(checker.typeToString(type))) {
				return true;
			}
			const elements = checker.getIndexInfosOfType(type);
			return elements.length > 0 && (checker.isArrayType(type) || checker.isTupleType(type) || checker.getPropertiesOfType(type).length === 0) && elements.every((element) => isLoose(element.type, visited));
		};
		const annotatedType = (annotation) => annotation && typeOf(annotation.typeAnnotation);
		/** 変数・引数の型の注釈か、関数の戻り値の型が、行の列を書いているか。 */
		const showsColumns = (annotation) => {
			const type = annotatedType(annotation);
			return type !== undefined && !isLoose(awaited(type));
		};
		const isNumber = (type) => checker.typeToString(checker.getBaseTypeOfLiteralType(type)) === 'number';

		/** 戻り値から中へ入った、同じファイルの関数の呼び出し。内側の呼び出しが後ろに並ぶ。 */
		let calls = [];
		const within = (next, find) => {
			const before = calls;
			calls = next;
			const found = find();
			calls = before;
			return found;
		};
		/** 今の問い合わせで、もう見た変数。どこか1つから行が来れば行なので、2度見る必要は無く、互いに代入し合う変数でも止まる。 */
		const visited = new Set();
		let isVisiting = false;
		const visitOnce = (variable, position, find) => {
			const [{ name }] = variable.defs;
			const key = [name, ...calls.map(({ call }) => call)].map(({ range }) => range.join('-')).concat(position ?? []).join(' ');
			if (visited.has(key)) {
				return false;
			}
			visited.add(key);
			if (isVisiting) {
				return find();
			}
			isVisiting = true;
			const found = find();
			isVisiting = false;
			visited.clear();
			return found;
		};

		/** 関数を使う箇所。同じファイルの中で、名前で呼ぶ箇所も含む。 */
		const usesOf = (node) => {
			const name = node.id ?? (node.parent.type === 'VariableDeclarator' ? node.parent.id : undefined);
			const variable = name && context.sourceCode.getDeclaredVariables(node.id ? node : node.parent).find((declared) => declared.name === name.name);
			return [node, ...variable?.references.map((reference) => reference.identifier) ?? []];
		};
		/** 識別子が指す、同じファイルの関数。 */
		const functionNamed = (node) => {
			const definition = node?.type === 'Identifier' ? definitionOf(node, context.sourceCode)?.node : undefined;
			return [definition, definition?.init].find((value) => isFunction(value));
		};
		const returnedBy = (node) => {
			if (node.type === 'ArrowFunctionExpression' && node.body.type !== 'BlockStatement') {
				return [node.body];
			}
			const visit = (child) => child.type === 'ReturnStatement' ? [child.argument]
				: isFunction(child) ? [] : context.sourceCode.visitorKeys[child.type].flatMap((key) => [child[key]].flat().filter(Boolean).flatMap(visit));
			return visit(node.body);
		};

		/** 配列のメソッドが、`raw.map((row) => …)` の `row` のように、コールバックの引数へ行を渡すか。 */
		const givesRow = (callback, index) => {
			const call = callback.parent;
			const callee = call.type === 'CallExpression' && call.arguments[0] === callback ? unwrap(call.callee) : undefined;
			if (callee?.type !== 'MemberExpression' || !isStandardCall(call)) {
				return false;
			}
			const name = staticName(callee, context.sourceCode);
			if (name === 'then') {
				return index === 0 && isRow(callee.object);
			}
			// 初期値の無い `reduce` は、最初の行から始まる。
			const startsWithRow = ['reduce', 'reduceRight'].includes(name) && index === 0 && call.arguments.length === 1;
			return (startsWithRow || (Object.hasOwn(rowParameters, name) && rowParameters[name].includes(index))) && isRow(callee.object);
		};

		/** 関数が、引数に行を受け取るか。戻り値から中へ入ったときは、その呼び出しだけを見る。 */
		const receivesRow = (called, parameter, position) => {
			const index = called.params.indexOf(parameter);
			const read = parameter.type === 'RestElement' ? index + (position ?? 0) : index;
			const isGiven = (call) => {
				if (parameter.type !== 'RestElement') {
					return isRow(call.arguments[index], position);
				}
				const collected = call.arguments.slice(index);
				// 展開の後ろの引数は、位置が決まらない。
				const isExact = position !== undefined && !collected.slice(0, position + 1).some(({ type }) => type === 'SpreadElement');
				return (isExact ? collected.slice(position, position + 1) : collected).some((argument) => isRow(argument.type === 'SpreadElement' ? argument.argument : argument));
			};
			const entered = calls.findIndex((outer) => outer.called === called);
			if (entered !== -1) {
				// ほかの呼び出しの引数は、この戻り値にならない。
				const { call, callback } = calls[entered];
				return within(calls.slice(0, entered), () => callback === undefined ? isGiven(call) : givesRow(callback, read));
			}
			return usesOf(called).some((use) => givesRow(use, read) || (use.parent.type === 'CallExpression' && use.parent.callee === use && isGiven(use.parent)));
		};

		/** 変数か引数の名前が、行か、行の配列を指すか。`position` は、`...rows` で受けた引数のうち、読む位置。 */
		const bindsRow = (node, position) => {
			const { parent } = node;
			switch (parent.type) {
				case 'VariableDeclarator':
					return parent.parent.parent.type === 'ForOfStatement' ? isRow(parent.parent.parent.right) : isRow(parent.init, position);
				case 'AssignmentExpression':
					return isRow(parent.right, position);
				case 'ForOfStatement':
					return isRow(parent.right);
				case 'ArrayPattern': {
					const loop = parent.parent.parent?.parent;
					const callee = loop?.type === 'ForOfStatement' && loop.right.type === 'CallExpression' ? unwrap(loop.right.callee) : undefined;
					// `for (const [index, row] of raw.entries())` の `row`。
					return bindsRow(parent, parent.elements.indexOf(node)) || (callee?.type === 'MemberExpression' && staticName(callee, context.sourceCode) === 'entries' && isStandardCall(loop.right)
						&& parent.elements[1] === node && isRow(callee.object));
				}
				case 'AssignmentPattern':
					return bindsRow(parent, position);
				case 'RestElement':
					if (parent.parent.type === 'ArrayPattern') {
						const moved = position === undefined ? undefined : position + parent.parent.elements.indexOf(parent);
						return bindsRow(parent.parent, moved > lastPosition ? undefined : moved);
					}
					return isFunction(parent.parent) && receivesRow(parent.parent, parent, position);
				case 'Property': {
					const name = staticName(parent, context.sourceCode);
					const { parent: outer } = parent.parent;
					return isRaw(typeOf(parent.parent), name) || (name === 'raw' && outer.type === 'VariableDeclarator' && outer.init !== null && holdsResult(outer.init));
				}
				case 'ArrowFunctionExpression':
				case 'FunctionDeclaration':
				case 'FunctionExpression':
					return receivesRow(parent, node, position);
				default:
					return false;
			}
		};

		/** 同じファイルの関数が、その呼び出しに行を返すか。 */
		const returnsRow = (entered, isResult = isRow) => {
			const { called } = entered;
			if (called === undefined || showsColumns(called.returnType) || calls.length >= deepestCalls || calls.some((outer) => outer.called === called)) {
				return false;
			}
			return within([...calls, entered], () => returnedBy(called).some((node) => isResult(node)));
		};

		/** メソッドの結果が行か。コールバックの戻り値が結果になるメソッドは、その戻り値を見る。 */
		const keepsRow = (call, name, receiver) => {
			const returns = (callback, isResult = isRow) => isFunction(callback)
				? !showsColumns(callback.returnType) && returnedBy(callback).some((node) => isResult(node))
				: returnsRow({ call, called: functionNamed(callback), callback }, isResult);
			const [first, second] = call.arguments;
			switch (name) {
				case 'map':
					// 配列を返すコールバックの結果は、`new Map(raw.map((row) => [row.id, row]))` のような組の並びで、行の並びではない。
					return returns(first, (node) => node?.type !== 'ArrayExpression' && isRow(node));
				case 'flatMap':
				case 'then':
					return returns(first) || returns(second);
				case 'catch':
					return isRow(receiver) || returns(first);
				case 'reduce':
				case 'reduceRight':
					return returns(first) || isRow(second ?? receiver);
				default:
					return rowMethods.includes(name) && isRow(receiver);
			}
		};

		/** `raw` か、そこから取り出した行か。型のキャストは、その場で違反にするので、先をたどらない。 */
		const isRow = (node, position) => {
			switch (node?.type) {
				case 'ChainExpression':
				case 'TSNonNullExpression':
				case 'TSSatisfiesExpression':
					return isRow(node.expression, position);
				case 'AwaitExpression':
					return isRow(node.argument);
				case 'LogicalExpression':
					return (node.operator !== '&&' && isRow(node.left)) || isRow(node.right);
				case 'ConditionalExpression':
					return isRow(node.consequent) || isRow(node.alternate);
				case 'ArrayExpression':
					return node.elements.some((element) => isRow(element?.type === 'SpreadElement' ? element.argument : element));
				case 'MemberExpression': {
					const name = staticName(node, context.sourceCode);
					const read = node.property.type === 'Literal' ? Number(node.property.value) : undefined;
					if (isRaw(typeOf(node.object), name) || (name === 'raw' && isLoose(typeOf(node)) && holdsResult(node.object))) {
						return true;
					}
					// 名前の付いた項目は、行の列。
					return node.computed && (name === undefined ? isNumber(typeOf(node.property)) : /^\d+$/.test(name)) && isRow(node.object, read);
				}
				case 'CallExpression': {
					const callee = unwrap(node.callee);
					if (callee.type === 'MemberExpression') {
						return isStandardCall(node) && keepsRow(node, staticName(callee, context.sourceCode), callee.object);
					}
					return returnsRow({ call: node, called: functionNamed(callee) });
				}
				case 'Identifier': {
					const variable = variableOf(node, context.sourceCode);
					const definition = definitionOf(node, context.sourceCode);
					if (!['Variable', 'Parameter'].includes(definition?.type) || (outermostPattern(definition.name).typeAnnotation !== undefined && !isLoose(awaited(typeOf(definition.name))))) {
						return false;
					}
					const assigned = variable.references.filter((reference) => reference.isWrite()).map((reference) => reference.identifier);
					// 関数の外の変数の値は、今の呼び出しで決まらない。
					const around = calls.slice(0, calls.findLastIndex(({ called }) => contains(called, definition.name)) + 1);
					return within(around, () => visitOnce(variable, position, () => [definition.name, ...assigned].some((name) => bindsRow(name, position))));
				}
				default:
					return false;
			}
		};
		const outermostPattern = (node) => ['ArrayPattern', 'ObjectPattern', 'AssignmentPattern', 'RestElement', 'Property'].includes(node.parent.type) ? outermostPattern(node.parent) : node;

		const add = (node, matches) => {
			if (matches) {
				violations.add(node);
			}
		};
		const functionOf = (node) => isFunction(node) ? node : functionOf(node.parent);
		// 戻り値の型を書いていない関数は、`platform/database` の中で行を渡しているだけのことがある。
		const visitReturned = (node, { returnType }) => add(node, showsColumns(returnType) && isRow(node));
		/** `const { raw }: { raw: Row[] } = result` のように、結果の `raw` に列を書いた型を付けたか。 */
		const retypesRaw = (type, given) => {
			const raw = type && given && isRaw(awaited(given), 'raw') ? checker.getPropertyOfType(checker.getNonNullableType(awaited(type)), 'raw') : undefined;
			return raw !== undefined && !isLoose(checker.getTypeOfSymbol(raw));
		};
		// `as unknown as { raw: Row[] }` は、包みを除いた元の値で見る。
		const visitCast = (node) => add(node, isRow(node.expression) || retypesRaw(typeOf(node.typeAnnotation), typeOf(unwrap(node.expression))));
		const visitFunction = (node) => {
			const uses = usesOf(node);
			// `then(({ raw }: { raw: Row[] }) => …)` のコールバックが受け取る値。
			const received = uses.flatMap((use) => {
				const contextual = checker.getContextualType(esTreeNodeToTSNodeMap.get(use));
				const signature = contextual && checker.getNonNullableType(contextual).getCallSignatures()[0];
				return signature === undefined ? [] : [signature.parameters];
			});
			// 名前で直接呼ぶ関数は、呼ぶ側の引数で見る。
			node.params.forEach((parameter, index) => {
				const { typeAnnotation } = parameter;
				add(parameter, (showsColumns(typeAnnotation) && uses.some((use) => givesRow(use, index)))
					|| received.some(({ [index]: given }) => retypesRaw(annotatedType(typeAnnotation), given && checker.getTypeOfSymbol(given))));
			});
			if (node.type === 'ArrowFunctionExpression' && node.body.type !== 'BlockStatement') {
				visitReturned(node.body, node);
			}
		};
		const visitArguments = (node) => {
			if (node.type === 'CallExpression' && context.sourceCode.getText(node.callee) === 'Object.assign' && isStandardCall(node)) {
				node.arguments.slice(1).forEach((argument) => add(argument, isRow(argument)));
			}
			const given = node.arguments.map((argument, index) => [argument, index]).filter(([argument]) => isRow(argument) || isResult(argument));
			if (given.length === 0) {
				return;
			}
			const parameters = checker.getResolvedSignature(esTreeNodeToTSNodeMap.get(node))?.parameters ?? [];
			for (const [argument, index] of given) {
				const parameter = parameters[Math.min(index, parameters.length - 1)];
				const type = parameter && checker.getTypeOfSymbol(parameter);
				add(argument, type !== undefined && (retypesRaw(type, typeOf(argument)) || (isRow(argument) && !isLoose(type))));
			}
		};

		return {
			TSAsExpression: visitCast,
			TSTypeAssertion: visitCast,
			ObjectExpression: (node) => node.properties.forEach((property) => add(property, property.type === 'SpreadElement' && isRow(property.argument))),
			VariableDeclarator: (node) => add(node, (showsColumns(node.id.typeAnnotation) && isRow(node.init)) || retypesRaw(annotatedType(node.id.typeAnnotation), node.init && typeOf(node.init))),
			// 残りの項目は、展開と同じく、読んだ列をすべて含む。
			RestElement: (node) => add(node, node.parent.type === 'ObjectPattern' && bindsRow(node.parent)),
			AssignmentExpression: (node) => add(node, isRow(node.right) && !isLoose(typeOf(node.left))),
			ReturnStatement: (node) => visitReturned(node.argument, functionOf(node)),
			ArrowFunctionExpression: visitFunction,
			FunctionDeclaration: visitFunction,
			FunctionExpression: visitFunction,
			CallExpression: visitArguments,
			NewExpression: visitArguments,
			'Program:exit': () => reportCounted([...violations], ['returningRows', file], '`RETURNING` の行は、項目を書いた業務の型に写します。`raw` の行に業務の型を付けたり、展開したりできません', numbers),
		};
	});

	const testImports = defineRule(({ context, file, report }) => {
		const { unitDirectory, rules: numbers } = rules.testImports;
		const testFile = `test/${file}`;
		const ownModule = testFile.startsWith(`${unitDirectory}/`) ? moduleOf(testFile.replace(unitDirectory, 'modules')) : null;
		return importVisitor(context.sourceCode, (node, specifier) => {
			const target = resolveImport(sourceRoot, context.filename, specifier).file;
			if (target === undefined || !target.startsWith('modules/') || isEntry(target)) {
				return;
			}
			const module = moduleOf(target);
			if (module === null || module !== ownModule) {
				report(node, ['testImports', testFile, target], `モジュールの内部を import できるのは、\`${unitDirectory}/<モジュール名>/\` の、そのモジュールのテストだけです。ほかのテストは \`public.ts\` だけを import できます。\`${target}\` を import できません`, numbers);
			}
		}, (node) => reportUnresolved(context, node));
	}, testRoot);

	const mockPaths = defineRule(({ context }) => ({
		CallExpression(node) {
			const name = vitestMockName(node.callee, context.sourceCode);
			if (name === undefined) {
				return;
			}
			const specifier = staticString(node.arguments[0], context.sourceCode);
			if (specifier === undefined && unwrap(node.arguments[0])?.type !== 'ImportExpression') {
				context.report({ node, message: `\`vi.${name}\` で差し替える先を調べられません。\`import('…')\` を引数に直接書くか、文字列で書いてください${explain(rules.mockPaths.rules)}` });
				return;
			}
			// Vitest は、`/src/` で始まるパスを、パッケージのルートからのパスとして読む。
			const target = specifier === undefined ? undefined : resolveImport(sourceRoot, context.filename, specifier.replace(/^\/src(?=\/)/, () => sourceRoot)).file;
			if (target !== undefined) {
				context.report({ node, message: `\`vi.${name}\` で \`src\` のファイルを指すときは、\`vi.${name}(import('…'))\` のように、\`import('…')\` で渡します。\`${target}\` のパスを文字列で書けません${explain(rules.mockPaths.rules)}` });
			}
		},
	}), testRoot);

	return {
		meta: { name: 'layer-rules' },
		rules: {
			'layers.allow': layersAllow,
			publicEntry,
			moduleDirections,
			leafModules,
			entity,
			bannedPackages,
			connectionMembers,
			clockAndRandom,
			returningRows,
			testImports,
			mockPaths,
		},
	};
}

export default createLayerRulesPlugin();
