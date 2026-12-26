/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import path from 'node:path';
import ts from 'typescript';
import { explain, lastPosition, rowMethods, rowParameters, rules, sourceRoot } from '../../../layer-rules/eslint-plugin.js';
import type { Violation } from '../../../layer-rules/eslint-plugin.js';

const upstreamRoot = path.join(sourceRoot, '../../backend-upstream');
const entitiesFile = path.join(upstreamRoot, 'exports/entities.ts');
const modulesRoot = path.join(sourceRoot, 'modules') + path.sep;

/** Reads backend-upstream from its source, because its built types can be older than the source. */
export const upstreamPaths = {
	'backend-upstream/entities': [entitiesFile],
	'backend-upstream/migrations': [path.join(upstreamRoot, 'exports/migrations.ts')],
	'@/*': [path.join(upstreamRoot, 'src/*')],
};

export interface EntityFlow {
	/** A path relative to `src`. */
	file: string;
	line: number;
}

/** A value written in the code: an expression, or what is found in it by going down the path. */
interface Value {
	expression: ts.Expression;
	/** Names of members, positions of an array as written, `anyElement`, and `restWithout` at the end. */
	path: string[];
	/** The position, if the value is one of those that a parameter like `...items` collects. */
	collectedAt?: string;
	/** The position of the first element, if the value is what `[a, ...rest] = value` leaves. */
	startsAt?: number;
	/** The call that gives the value to a parameter. */
	givenBy?: ts.Node;
	/** The calls whose results led into the functions around the expression, the innermost last. */
	calls?: Entered[];
}

/** A function whose result was followed, and the call that runs it, also as a callback. */
interface Entered {
	call: ts.CallExpression;
	called: FunctionNode;
}

/** A variable or parameter that was already followed, so that a cycle ends. */
interface Reached {
	declaration: ts.Declaration;
	path: string[];
	calls: Entered[];
}

const anyElement = '*';
const isPosition = (step: string | undefined) => step === anyElement || /^\d+$/.test(step ?? '');
/** `node = { next: node.next.next }` leads to longer and longer paths. */
const longestPath = 5;
/** Helpers that call several others lead to more and more ways through them. */
const deepestCalls = 5;
const plainTypes = ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.BigIntLike | ts.TypeFlags.ESSymbolLike
	| ts.TypeFlags.VoidLike | ts.TypeFlags.Null | ts.TypeFlags.Never;

const restMark = '...';
/** The step to the members that `const { a, b, ...rest } = value` leaves. */
const restWithout = (names: string[]) => restMark + [...new Set(names)].sort().join(',');
const omittedBy = (step: string | undefined) => step?.startsWith(restMark) ? step.slice(restMark.length).split(',') : undefined;

/** Goes further down from a value. The rest of an object does not lead to a member taken out of it. */
function follow({ collectedAt, startsAt = 0, ...value }: Value, written: string[]): Value[] {
	// `[, ...list] = list` moves the position further each time.
	const steps = written.map((step, index) => index > 0 || startsAt === 0 || step === anyElement || !isPosition(step) ? step
		: Number(step) + startsAt > lastPosition ? anyElement : String(Number(step) + startsAt));
	if (collectedAt !== undefined && steps.length > 0) {
		const [position, ...inside] = steps;
		return [position, collectedAt].includes(anyElement) || position === collectedAt ? follow(value, inside) : [];
	}
	const omitted = omittedBy(value.path.at(-1));
	if (omitted === undefined || steps.length === 0) {
		return [{ ...value, path: [...value.path, ...steps] }];
	}
	const [step, ...others] = steps;
	const omittedNext = omittedBy(step);
	const kept = omittedNext === undefined ? step! : restWithout([...omitted, ...omittedNext]);
	return omitted.includes(step!) ? [] : [{ ...value, path: [...value.path.slice(0, -1), kept, ...others] }];
}

const wholeOf = (expression: ts.Expression): Value => ({ expression, path: [] });

type FunctionNode = ts.FunctionLikeDeclaration & { body: ts.ConciseBody };

const isFunctionNode = (node: ts.Node | undefined): node is FunctionNode => node !== undefined
	&& (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isMethodDeclaration(node))
	&& node.body !== undefined;
const fileOf = (node: ts.Node) => path.normalize(node.getSourceFile().fileName);
const isInModules = (node: ts.Node | undefined) => node !== undefined && fileOf(node).startsWith(modulesRoot);
const isOutsideModules = (node: ts.Node) => fileOf(node).startsWith(sourceRoot + path.sep) && !isInModules(node);

const assignments: ts.SyntaxKind[] = [
	ts.SyntaxKind.EqualsToken, ts.SyntaxKind.QuestionQuestionEqualsToken, ts.SyntaxKind.BarBarEqualsToken, ts.SyntaxKind.AmpersandAmpersandEqualsToken,
];
const isMember = (node: ts.Node) => ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
const isAssignment = (node: ts.Node): node is ts.BinaryExpression => ts.isBinaryExpression(node) && assignments.includes(node.operatorToken.kind);

function returnExpressions(node: FunctionNode): ts.Expression[] {
	if (!ts.isBlock(node.body)) {
		return [node.body];
	}
	const found: ts.Expression[] = [];
	const visit = (child: ts.Node) => {
		if (ts.isFunctionLike(child)) {
			return;
		}
		if (ts.isReturnStatement(child) && child.expression !== undefined) {
			found.push(child.expression);
		}
		ts.forEachChild(child, visit);
	};
	ts.forEachChild(node.body, visit);
	return found;
}

/**
 * Finds where Entity values enter `modules`. One place is either an argument that holds an Entity, or
 * a function that implements a port and returns one, however many callers, columns or returns it has.
 * A port without a readable implementation is placed at the declaration of its member. An argument of
 * the standard library and an assignment to a member also count where they give a row the type of a
 * view, as in `views.push(row)`. A variable only counts where it is passed on.
 */
export function findEntityFlows(program: ts.Program): EntityFlow[] {
	const checker = program.getTypeChecker();
	const entities = readEntities(program);
	const flows = new Set<ts.Node>();
	const inspected = new Map<ts.Node, Set<ts.Type>>();
	const files = program.getSourceFiles().filter(isOutsideModules);

	/** The values that each variable, each parameter and each written member receives anywhere, whatever their order. */
	function collectBoundValues() {
		const values = new Map<ts.Node, Value[]>();
		const bind = (target: ts.Node, value: Value) => {
			const bindTo = (child: ts.Node, step: string) => follow(value, [step]).forEach(picked => bind(child, picked));
			if (ts.isIdentifier(target)) {
				const variable = declarationOf(checker.getSymbolAtLocation(target));
				if (variable !== undefined) {
					values.set(variable, [...values.get(variable) ?? [], value]);
				}
			} else if (isMember(target)) {
				values.set(target, [value]);
			} else if (ts.isArrayBindingPattern(target) || ts.isArrayLiteralExpression(target)) {
				target.elements.forEach((element, index) => {
					const isRest = ts.isSpreadElement(element) || (ts.isBindingElement(element) && element.dotDotDotToken !== undefined);
					if (isRest) {
						bind(element, { ...value, startsAt: (value.startsAt ?? 0) + index });
					} else {
						bindTo(element, String(index));
					}
				});
			} else if (ts.isObjectBindingPattern(target)) {
				const names = target.elements.filter(element => element.dotDotDotToken === undefined).map(element => nameOf(element.propertyName ?? element.name));
				target.elements.forEach((element, index) => bindTo(element, names[index] ?? restWithout(names)));
			} else if (ts.isObjectLiteralExpression(target)) {
				target.properties.forEach(property => {
					if (ts.isPropertyAssignment(property)) {
						bindTo(property.initializer, nameOf(property.name));
					} else if (ts.isShorthandPropertyAssignment(property)) {
						bindTo(property.name, property.name.text);
					}
				});
			} else if (ts.isBindingElement(target) || ts.isParameter(target)) {
				bind(target.name, value);
			} else if (ts.isSpreadElement(target)) {
				bind(target.expression, value);
			} else if (isAssignment(target)) {
				// The default of an element in `[first = other] = values`.
				bind(target.left, value);
			}
		};
		const collect = (node: ts.Node) => {
			if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) && node.initializer !== undefined) {
				bind(node.name, wholeOf(node.initializer));
			} else if (isAssignment(node)) {
				bind(node.left, wholeOf(node.right));
			} else if (ts.isForOfStatement(node)) {
				const target = ts.isVariableDeclarationList(node.initializer) ? node.initializer.declarations[0]!.name : node.initializer;
				const isEntry = ts.isArrayBindingPattern(target) && isMap(checker.getTypeAtLocation(node.expression));
				// The path into a Map leads to its values, and not to the pairs with their keys.
				const element = isEntry ? target.elements[1] : target;
				if (element !== undefined) {
					bind(element, { expression: node.expression, path: [anyElement] });
				}
			} else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
				const { declaration, parameters, args } = readCall(node);
				if (isStandard(declaration)) {
					args.forEach((argument, index) => checker.getTypeAtLocation(argument).getCallSignatures().forEach(callback => {
						if (callback.declaration !== undefined && isOutsideModules(callback.declaration)) {
							callback.parameters.forEach((parameter, position) => receivedValues(node, index, position)
								.forEach(value => bind(parameter.valueDeclaration!, { ...value, givenBy: node })));
						}
					}));
				} else if (declaration !== undefined && isOutsideModules(declaration)) {
					args.forEach((argument, index) => {
						const parameter = parameters[Math.min(index, parameters.length - 1)]?.valueDeclaration;
						if (parameter !== undefined) {
							const isElement = ts.isParameter(parameter) && parameter.dotDotDotToken === undefined;
							const position = args.slice(0, index).some(ts.isSpreadElement) ? anyElement : String(index - parameters.length + 1);
							bind(parameter, ts.isSpreadElement(argument) ? { expression: argument.expression, path: isElement ? [anyElement] : [], givenBy: node }
								: { ...wholeOf(argument), collectedAt: isElement ? undefined : position, givenBy: node });
						}
					});
				}
			}
			ts.forEachChild(node, collect);
		};
		files.forEach(collect);
		return values;
	}

	/** Whether a value of the type carries an Entity, or columns taken over from one by a spread. */
	const holdsEntity = (type: ts.Type) => holds(type, declaration => entities.has(declaration));

	/** Whether a value of the type carries one of a declared type. Functions are not entered. */
	function holds(type: ts.Type, isTarget: (declaration: ts.Node) => boolean, seen = new Set<ts.Type>()): boolean {
		if (seen.has(type)) {
			return false;
		}
		seen.add(type);
		if (type.isUnionOrIntersection()) {
			return type.types.some(part => holds(part, isTarget, seen));
		}
		if (type.flags & ts.TypeFlags.TypeParameter) {
			const constraint = checker.getBaseConstraintOfType(type);
			return constraint !== undefined && holds(constraint, isTarget, seen);
		}
		if (!(type.flags & ts.TypeFlags.Object)) {
			return false;
		}
		const declarations = type.getSymbol()?.declarations ?? [];
		if (declarations.some(isTarget)) {
			return true;
		}

		const { objectFlags } = type as ts.ObjectType;
		const isExternal = declarations.some(declaration => program.isSourceFileDefaultLibrary(declaration.getSourceFile()) || fileOf(declaration).includes('/node_modules/'));
		if (isExternal && !(objectFlags & ts.ObjectFlags.Mapped)) {
			// `Repository<MiUser>` gives access to rows, but is not a row.
			return program.isSourceFileDefaultLibrary(declarations[0]!.getSourceFile())
				&& (objectFlags & ts.ObjectFlags.Reference) !== 0
				&& checker.getTypeArguments(type as ts.TypeReference).some(argument => holds(argument, isTarget, seen));
		}
		return checker.getIndexInfosOfType(type).some(info => holds(info.type, isTarget, seen))
			|| checker.getPropertiesOfType(type).some(property => property.declarations?.some(declaration => isTarget(declaration.parent))
				|| holds(checker.getTypeOfSymbol(property), isTarget, seen));
	}

	const awaited = (type: ts.Type) => checker.getAwaitedType(type) ?? type;
	const isStandard = (node: ts.Node | undefined) => node !== undefined && program.isSourceFileDefaultLibrary(node.getSourceFile());
	const isMap = (type: ts.Type) => type.getSymbol()?.name.endsWith('Map') === true && isStandard(type.getSymbol()?.declarations?.[0]);
	type MethodCall = ts.CallExpression & { expression: ts.PropertyAccessExpression };
	const isStandardMethod = (node: ts.Node): node is MethodCall => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
		&& isStandard(checker.getResolvedSignature(node)?.declaration);

	/** Whether what the path leads to in the type carries an Entity. */
	const showsAlong = (type: ts.Type, steps: string[]) => {
		const omitted = omittedBy(steps.at(-1));
		return typesAlong(type, steps).some(found => omitted === undefined ? holdsEntity(found)
			: checker.getPropertiesOfType(checker.getNonNullableType(awaited(found))).some(member => !omitted.includes(member.name)
				&& (member.declarations?.some(({ parent }) => entities.has(parent)) || holdsEntity(checker.getTypeOfSymbol(member)))));
	};
	const showsEntity = ({ expression, path: steps }: Value) => showsAlong(checker.getTypeAtLocation(expression), steps);

	/** The types found by going down the path. A path that the type does not know has none. */
	const typesAlong = (type: ts.Type, steps: string[]) => steps.reduce((types, step) => types.flatMap(part => typesAt(part, step)), [type]);
	const typesOf = ({ expression, path: steps }: Value) => typesAlong(checker.getTypeAtLocation(expression), steps);

	function typesAt(type: ts.Type, step: string): ts.Type[] {
		if (omittedBy(step) !== undefined) {
			return [type];
		}
		const value = checker.getNonNullableType(awaited(type));
		if (value.isUnion()) {
			return value.types.flatMap(part => typesAt(part, step));
		}
		const member = checker.getPropertyOfType(value, step);
		const element = isPosition(step) ? checker.getIndexTypeOfType(value, ts.IndexKind.Number) : undefined;
		const found = member !== undefined ? checker.getTypeOfSymbol(member) : element ?? checker.getIndexTypeOfType(value, ts.IndexKind.String);
		if (found !== undefined) {
			return [found];
		}
		// A Map holds its last type argument, and a Set or an iterator the first one.
		const held = step === anyElement && isStandard(value.getSymbol()?.declarations?.[0]) && (value as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference
			? checker.getTypeArguments(value as ts.TypeReference) : [];
		return held.slice(...(isMap(value) ? [1, 2] : [0, 1]));
	}

	/** A column or a missing row does not lead back to a row, as after a check for null. */
	const isPlain = (type: ts.Type) => partsOf(type).every(({ flags }) => (flags & plainTypes) !== 0);

	/**
	 * The value and the values it is taken from, so that an assertion or a declared type does not hide a row.
	 * Where the type of a variable or a collection shows the Entity, it hides nothing: a check may have ruled
	 * the Entity out, so that the type where it is used decides.
	 */
	function sourcesOf(value: Value, visited: Reached[] = []): Value[] {
		const { expression, path: steps, calls = [] } = value;
		const next = (sources: Value[]) => [value, ...sources.flatMap(source => sourcesOf({ calls, ...source }, visited))];
		const same = (...expressions: ts.Expression[]) => next(expressions.map(child => ({ expression: child, path: steps })));
		const unlessShown = (source: Value) => showsEntity(source) ? [value] : next([source]);

		if (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isTypeAssertionExpression(expression)
			|| ts.isSatisfiesExpression(expression) || ts.isNonNullExpression(expression) || ts.isAwaitExpression(expression)) {
			return same(expression.expression);
		}
		if (ts.isConditionalExpression(expression)) {
			return same(expression.whenTrue, expression.whenFalse);
		}
		if (isAssignment(expression) && ts.isIdentifier(expression.left)) {
			return same(expression.left);
		}
		if (ts.isBinaryExpression(expression)) {
			switch (expression.operatorToken.kind) {
				case ts.SyntaxKind.QuestionQuestionToken:
				case ts.SyntaxKind.BarBarToken:
					return same(expression.left, expression.right);
				case ts.SyntaxKind.AmpersandAmpersandToken:
					return same(expression.right);
			}
		}
		if (isPlain(checker.getTypeAtLocation(expression))) {
			return [value];
		}
		if (ts.isPropertyAccessExpression(expression)) {
			return unlessShown({ expression: expression.expression, path: [expression.name.text, ...steps] });
		}
		if (ts.isElementAccessExpression(expression)) {
			const { argumentExpression: key } = expression;
			return unlessShown({ expression: expression.expression, path: [ts.isStringLiteralLike(key) || ts.isNumericLiteral(key) ? key.text : anyElement, ...steps] });
		}
		if (ts.isIdentifier(expression)) {
			const declaration = declarationOf(checker.getSymbolAtLocation(expression));
			if (declaration === undefined || steps.length > longestPath) {
				return [value];
			}
			// A variable outside a called function has its value from anywhere, and not from this call.
			const around = calls.slice(0, calls.map(({ called }) => isInside(declaration, called)).lastIndexOf(true) + 1);
			if (visited.some(other => other.declaration === declaration && isCovered(steps, other.path) && isSameList(callsOf(other), callsOf({ calls: around })))) {
				return [value];
			}
			visited.push({ declaration, path: steps, calls: around });
			// A parameter of a function that was entered by its result only has the arguments of that call.
			const entered = around.findIndex(({ called }) => called === functionAround(declaration));
			const isShown = showsAlong(checker.getTypeAtLocation(declaration), steps);
			return next((bound.get(declaration) ?? [])
				.filter(({ givenBy }) => givenBy === undefined || entered === -1 || givenBy === around[entered]!.call)
				.flatMap(source => follow({ ...source, calls: source.givenBy === undefined || entered === -1 ? around : around.slice(0, entered) }, steps))
				.filter(source => !isShown || !showsEntity(source)));
		}
		if (isStandardMethod(expression)) {
			const { receiver, results } = resultsOf(expression, value);
			return next(receiver === undefined || showsEntity(receiver) ? results : [receiver, ...results]);
		}
		if (ts.isCallExpression(expression)) {
			return next(returnedBy(checker.getResolvedSignature(expression)?.declaration, expression, value));
		}
		return steps.length > 0 ? next(contentsOf(value)) : [value];
	}

	/** The values that the call gets from a function outside `modules`, unless the function is counted itself for returning a type of the module. */
	function returnedBy(called: ts.Node | undefined, call: ts.CallExpression, { path: steps, calls = [] }: Omit<Value, 'expression'>): Value[] {
		if (!isFunctionNode(called) || !isOutsideModules(called) || calls.length >= deepestCalls || calls.some(entered => entered.called === called) || expectedReturn(called) !== undefined) {
			return [];
		}
		return returnExpressions(called).map(expression => ({ expression, path: steps, calls: [...calls, { call, called }] }));
	}

	/** The values that the call gets from its callback, which is written in place or named. */
	function returnedByCallback(callback: ts.Expression | undefined, call: ts.CallExpression, value: Omit<Value, 'expression'>): Value[] {
		if (callback === undefined) {
			return [];
		}
		if (isFunctionNode(callback)) {
			return expectedReturn(callback) !== undefined ? [] : returnExpressions(callback).map(expression => ({ ...value, expression }));
		}
		return returnedBy(checker.getTypeAtLocation(callback).getCallSignatures()[0]?.declaration, call, value);
	}

	const isInside = (node: ts.Node, outer: ts.Node): boolean => ts.findAncestor(node, parent => parent === outer) !== undefined;
	const functionAround = (node: ts.Node) => ts.findAncestor(node, ts.isFunctionLike);
	/** Whether another path leads to the same or to more. The rest of an object is less than an object with fewer members taken out. */
	const isCovered = (steps: string[], other: string[]) => {
		const omitted = omittedBy(steps.at(-1));
		const omittedByOther = omittedBy(other.at(-1));
		return isSameList(omitted === undefined ? steps : steps.slice(0, -1), omittedByOther === undefined ? other : other.slice(0, -1))
			&& (omittedByOther ?? []).every(name => omitted?.includes(name));
	};
	const callsOf = ({ calls }: Pick<Reached, 'calls'>) => calls.map(({ call }) => call);
	const isSameList = <T>(one: T[], other: T[]) => one.length === other.length && one.every((item, index) => item === other[index]);

	/** Where the result of a method of the standard library comes from: what it is called on, and the values of its callback. */
	function resultsOf(call: MethodCall, { path: steps, calls }: Omit<Value, 'expression'>): { receiver?: Value; results: Value[] } {
		const { expression, name: { text: name } } = call.expression;
		const returned = call.arguments.slice(0, 2).flatMap(argument => returnedByCallback(argument, call, { path: steps, calls }));
		const element: Value = { expression, path: [anyElement, ...steps] };
		switch (name) {
			case 'at':
			case 'find':
			case 'findLast':
			case 'get':
			case 'pop':
			case 'shift':
				return { receiver: element, results: [] };
			case 'entries':
				// An entry is the position and the element.
				return steps[1] === '0' ? { results: [] } : { receiver: { expression, path: steps.length === 0 ? [] : [anyElement, ...steps.slice(2)] }, results: [] };
			case 'bind':
				return { receiver: wholeOf(expression), results: [] };
			case 'then':
				return { results: returned };
			case 'catch':
				return { receiver: { expression, path: steps }, results: returned };
			case 'reduce':
			case 'reduceRight':
				return { results: [...returned, call.arguments[1] === undefined ? element : { expression: call.arguments[1], path: steps }] };
		}
		if (rowMethods.includes(name) || ['concat', 'values'].includes(name)) {
			// The elements stay, but not their positions.
			return { receiver: { expression, path: steps.length === 0 ? [] : [anyElement, ...steps.slice(1)] }, results: [] };
		}
		return { results: steps.length === 0 ? [] : contentsOf({ expression: call, path: steps, calls }) };
	}

	/** The names that a part of an object literal always writes. A spread may leave out an optional member. */
	function namesWritten(property: ts.ObjectLiteralElementLike): string[] {
		if (!ts.isSpreadAssignment(property)) {
			return [nameOf(property.name)];
		}
		const [first, ...others] = partsOf(checker.getTypeAtLocation(property.expression))
			.map(part => checker.getPropertiesOfType(part).filter(({ flags }) => (flags & (ts.SymbolFlags.Optional | ts.SymbolFlags.Accessor | ts.SymbolFlags.Method)) === 0).map(({ name }) => name));
		return first!.filter(name => others.every(names => names.includes(name)));
	}

	/** The values that an expression puts together, or those the path leads to. */
	function contentsOf({ expression, path: steps, calls }: Value): Value[] {
		const [step, ...rest] = steps;
		const omitted = omittedBy(step);
		const isAny = step === undefined || step === anyElement || omitted !== undefined;
		const inside = (child: ts.Expression): Value => ({ expression: child, path: rest });
		if (ts.isObjectLiteralExpression(expression)) {
			return expression.properties.flatMap((property, index) => {
				// A member replaces what is written before it.
				const replaced = expression.properties.slice(index + 1).flatMap(namesWritten);
				if (ts.isSpreadAssignment(property)) {
					const isWhole = step === undefined || omitted !== undefined;
					return !isAny && replaced.includes(step) ? []
						: [{ expression: property.expression, path: isWhole && replaced.length > 0 ? [restWithout([...omitted ?? [], ...replaced])] : steps }];
				}
				const name = nameOf(property.name);
				if (replaced.includes(name) || omitted?.includes(name) || (!isAny && name !== step)) {
					return [];
				}
				return ts.isPropertyAssignment(property) ? [inside(property.initializer)] : ts.isShorthandPropertyAssignment(property) ? [inside(property.name)] : [];
			});
		}
		if (ts.isArrayLiteralExpression(expression)) {
			const { elements } = expression;
			return elements.filter((_, index) => isAny || elements.some(ts.isSpreadElement) || String(index) === step)
				.map(element => ts.isSpreadElement(element) ? { expression: element.expression, path: step === undefined ? [] : [anyElement, ...rest] } : inside(element));
		}
		if (isStandardMethod(expression)) {
			const { text: name } = expression.expression.name;
			const callback = name === 'from' ? expression.arguments[1] : ['map', 'flatMap'].includes(name) ? expression.arguments[0] : undefined;
			return returnedByCallback(callback, expression, { path: name === 'flatMap' ? steps : rest, calls });
		}
		return [];
	}

	const passesEntity = (value: Value, visited: Reached[] = []): boolean => sourcesOf(value, visited)
		.some(source => showsEntity(source) || (source.path.length === 0 && contentsOf(source).some(content => passesEntity({ calls: source.calls, ...content }, visited))));

	/** What a method of the standard library gives to a parameter of the callback at the index. */
	function receivedValues(call: ts.CallExpression | ts.NewExpression, index: number, position: number): Value[] {
		if (!isStandardMethod(call)) {
			return [];
		}
		const { name: { text: name }, expression: receiver } = call.expression;
		const elementOf = (expression: ts.Expression): Value => ({ expression, path: [anyElement] });
		if (name === 'from') {
			return index === 1 && position === 0 ? [elementOf(call.arguments[0]!)] : [];
		}
		if (index !== 0) {
			return [];
		}
		if (name === 'then') {
			return position === 0 ? [wholeOf(receiver)] : [];
		}
		if (['reduce', 'reduceRight'].includes(name) && position === 0) {
			return resultsOf(call, { path: [] }).results;
		}
		return Object.hasOwn(rowParameters, name) && rowParameters[name]!.includes(position) ? [elementOf(receiver)] : [];
	}

	/** The function a call runs and what it is given, also when it is called or bound by `call` and `bind`. */
	function readCall(node: ts.CallExpression | ts.NewExpression) {
		const signature = checker.getResolvedSignature(node);
		const callee = node.expression;
		const args = [...node.arguments ?? []];
		if (ts.isPropertyAccessExpression(callee) && ['bind', 'call'].includes(callee.name.text) && isStandard(signature?.declaration)) {
			const called = checker.getTypeAtLocation(callee.expression).getCallSignatures()[0];
			return { declaration: called?.declaration, parameters: called?.parameters ?? [], args: args.slice(1) };
		}
		return { declaration: signature?.declaration, parameters: signature?.parameters ?? [], args };
	}

	const nameOf = (name: ts.PropertyName | ts.BindingName) => name.getText().replace(/^['"]|['"]$/g, '');

	function declarationOf(symbol: ts.Symbol | undefined): ts.Declaration | undefined {
		if (symbol === undefined) {
			return undefined;
		}
		const declaration = (symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol).declarations?.[0];
		return declaration !== undefined && ts.isShorthandPropertyAssignment(declaration)
			? declarationOf(checker.getShorthandAssignmentValueSymbol(declaration))
			: declaration;
	}

	function implementationOf(declaration: ts.Node | undefined): FunctionNode | undefined {
		if (declaration === undefined || isFunctionNode(declaration)) {
			return declaration;
		}
		if (ts.isBindingElement(declaration)) {
			const name = declaration.propertyName ?? declaration.name;
			const member = ts.isIdentifier(name) ? checker.getPropertyOfType(checker.getTypeAtLocation(declaration.parent), name.text) : undefined;
			return implementationOf(declarationOf(member));
		}
		if (ts.isShorthandPropertyAssignment(declaration)) {
			return implementationOf(declarationOf(checker.getShorthandAssignmentValueSymbol(declaration)));
		}
		const value = ts.isPropertyAssignment(declaration) || ts.isVariableDeclaration(declaration) ? declaration.initializer : declaration;
		for (const { expression: source, path: steps } of value !== undefined && ts.isExpression(value) ? sourcesOf(wholeOf(value)) : []) {
			if (steps.length > 0) {
				continue;
			}
			if (isFunctionNode(source)) {
				return source;
			}
			if (ts.isIdentifier(source) || ts.isPropertyAccessExpression(source)) {
				const target = declarationOf(checker.getSymbolAtLocation(source));
				if (target !== undefined && target !== declaration) {
					return implementationOf(target);
				}
			}
		}
		return undefined;
	}

	const returnTypeOf = (type: ts.Type | undefined) => {
		const returned = type && checker.getNonNullableType(type).getCallSignatures()[0]?.getReturnType();
		return returned && awaited(returned);
	};

	/** Returns whether the function itself returns an Entity. */
	function inspectFunction(node: FunctionNode, expected: ts.Type | undefined): boolean {
		const returned = returnExpressions(node);
		const returnsEntity = returned.some(expression => passesEntity(wholeOf(expression)));
		if (returnsEntity) {
			flows.add(node);
		}
		const done = inspected.get(node) ?? new Set();
		if (expected !== undefined && !done.has(expected)) {
			inspected.set(node, done.add(expected));
			returned.forEach(expression => inspectPorts(expression, expected, node));
		}
		return returnsEntity;
	}

	/** Returns whether the implementation could be read. Without it, the declaration counts unless `isReadElsewhere`. */
	function inspectPort(declaration: ts.Declaration | undefined, type: ts.Type, expected: ts.Type, place: ts.Node, isReadElsewhere = false): boolean {
		const implementation = implementationOf(declaration);
		if (isInModules(implementation ?? declaration) || (implementation === undefined && isReadElsewhere)) {
			return implementation !== undefined;
		}
		const isCounted = implementation !== undefined && isOutsideModules(implementation) && inspectFunction(implementation, returnTypeOf(expected));
		// A generic function returns an Entity only where it is used with one.
		if (!isCounted && type.getCallSignatures().some(signature => holdsEntity(signature.getReturnType()))) {
			flows.add(declaration !== undefined && isOutsideModules(declaration) ? declaration : place);
		}
		return implementation !== undefined;
	}

	const partsOf = (type: ts.Type) => type.isUnion() ? type.types : [type];

	/**
	 * Whether a value of the type can have the shape. Compares member by member, because an object literal as a
	 * whole is not assignable once it has a member too many, and a flag may only be known when it runs.
	 */
	const fits = (given: ts.Type, shape: ts.Type) => checker.getPropertiesOfType(shape).every(member => {
		const property = checker.getPropertyOfType(given, member.name);
		return property === undefined
			? (member.flags & ts.SymbolFlags.Optional) !== 0
			: partsOf(checker.getTypeOfSymbol(property)).some(part => checker.isTypeAssignableTo(part, checker.getTypeOfSymbol(member)));
	});

	/** Inspects the members that `modules` declared. The other members of a shared object do not reach it through a type. */
	function inspectMembers(type: ts.Type, expected: ts.Type, inspect: (member: ts.Symbol, declaration: ts.Declaration | undefined, type: ts.Type) => void, ancestors: ts.Type[] = []) {
		const target = checker.getNonNullableType(expected);
		const source = checker.getNonNullableType(type);
		if (source.isUnion() || target.isUnion()) {
			// A port of a shape the value does not have is never called.
			partsOf(source).forEach(given => partsOf(target).filter(shape => fits(given, shape))
				.forEach(shape => inspectMembers(given, shape, inspect, ancestors)));
			return;
		}
		if (ancestors.includes(target) || !(target.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))) {
			return;
		}
		for (const member of checker.getPropertiesOfType(target)) {
			const property = checker.getPropertyOfType(source, member.name);
			if (property === undefined || !member.declarations?.some(declaration => fileOf(declaration).startsWith(sourceRoot + path.sep))) {
				continue;
			}
			const memberType = checker.getNonNullableType(checker.getTypeOfSymbol(property));
			if (memberType.getCallSignatures().length > 0) {
				inspect(member, property.valueDeclaration ?? property.declarations?.[0], memberType);
			} else {
				inspectMembers(memberType, checker.getTypeOfSymbol(member), inspect, [...ancestors, target]);
			}
		}
	}

	function inspectPorts(expression: ts.Expression, expected: ts.Type, place: ts.Node) {
		const used = partsOf(checker.getNonNullableType(awaited(checker.getTypeAtLocation(expression))));
		const read = new Set<ts.Symbol>();
		// The sources of a value come after it, so that its implementations are read before its declared type.
		for (const source of sourcesOf(wholeOf(expression)).reverse()) {
			const hasSources = sourcesOf(source).length > 1;
			for (const type of typesOf(source)) {
				const parts = partsOf(checker.getNonNullableType(awaited(type)));
				// A check may have left only some of the shapes where the value is used.
				parts.filter(part => parts.length === 1 || used.some(shape => fits(part, shape)))
					.forEach(part => inspectMembers(part, expected, (member, declaration, memberType) => {
						if (inspectPort(declaration, memberType, checker.getTypeOfSymbol(member), place, hasSources && read.has(member))) {
							read.add(member);
						}
					}));
			}
		}
	}

	function inspectArgument(argument: ts.Expression, parameter: ts.Type) {
		const type = checker.getNonNullableType(checker.getTypeAtLocation(argument));
		if (passesEntity(wholeOf(argument))) {
			flows.add(argument);
		}
		if (type.getCallSignatures().length > 0) {
			inspectPort(implementationOf(argument), type, parameter, argument);
		} else {
			inspectPorts(argument, parameter, argument);
		}
	}

	/** While the type still shows the Entity, the row can be found where it is passed on. */
	const hidesEntity = (type: ts.Type, value: Value) => holds(type, isInModules) && !holdsEntity(type) && passesEntity(value);

	/** Inspects an argument of a function declared outside `modules`. */
	function inspectOutsideCall(call: ts.CallExpression | ts.NewExpression, index: number, argument: ts.Expression, parameter: ts.Type, isStandardCall: boolean) {
		const received = checker.getNonNullableType(parameter).getCallSignatures().flatMap(signature => signature.parameters);
		const isCallback = sourcesOf(wholeOf(argument)).flatMap(typesOf).some(type => type.getCallSignatures()
			.some(({ declaration, parameters }) => isInModules(declaration)
				&& received.slice(0, parameters.length).map(value => checker.getTypeOfSymbol(value))
					.some((value, position) => holdsEntity(value) || (isStandardCall && receivedValues(call, index, position)
						.some(source => hidesEntity(value, source))))));
		if (isCallback || (isStandardCall && hidesEntity(parameter, wholeOf(argument)))) {
			flows.add(argument);
		}
	}

	/** Whether a written type refers to a type declared in `modules`, also through a local alias. */
	function mentionsModules(node: ts.Node, visited = new Set<ts.Node>()): boolean {
		if (visited.has(node)) {
			return false;
		}
		visited.add(node);
		if (ts.isTypeReferenceNode(node)) {
			const declaration = declarationOf(checker.getSymbolAtLocation(node.typeName));
			if (isInModules(declaration) || (declaration !== undefined && ts.isTypeAliasDeclaration(declaration) && isOutsideModules(declaration) && mentionsModules(declaration.type, visited))) {
				return true;
			}
		}
		return ts.forEachChild(node, child => mentionsModules(child, visited)) ?? false;
	}

	/** A function that says it returns a row does not pass it off as a type of the module. */
	const hidesRow = (declared: ts.Type) => !holdsEntity(declared);

	function expectedReturn(node: FunctionNode): ts.Type | undefined {
		if (node.type !== undefined && mentionsModules(node.type)) {
			const type = checker.getTypeFromTypeNode(node.type);
			return hidesRow(type) ? awaited(type) : undefined;
		}
		const contextual = ts.isMethodDeclaration(node) && ts.isObjectLiteralExpression(node.parent)
			? memberOf(checker.getContextualType(node.parent), node.name)
			: ts.isArrowFunction(node) || ts.isFunctionExpression(node) ? checker.getContextualType(node) : undefined;
		const signatures = contextual === undefined ? [] : checker.getNonNullableType(contextual).getCallSignatures();
		const isPort = signatures.some(signature => {
			const { declaration } = signature;
			return isInModules(declaration) || (declaration?.type !== undefined && !ts.isJSDocSignature(declaration) && mentionsModules(declaration.type) && hidesRow(signature.getReturnType()));
		});
		return isPort ? returnTypeOf(contextual) : undefined;
	}

	function memberOf(type: ts.Type | undefined, name: ts.PropertyName) {
		const member = type && checker.getPropertyOfType(checker.getNonNullableType(type), nameOf(name));
		return member && checker.getTypeOfSymbol(member);
	}

	function visit(node: ts.Node) {
		if (isFunctionNode(node)) {
			const expected = expectedReturn(node);
			if (expected !== undefined) {
				inspectFunction(node, expected);
			}
		} else if (ts.isObjectLiteralExpression(node)) {
			// A port can also be filled with a function written elsewhere.
			const contextual = checker.getContextualType(node);
			for (const property of node.properties) {
				if (contextual !== undefined && (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property))) {
					const expected = memberOf(contextual, property.name);
					if (expected && checker.getNonNullableType(expected).getCallSignatures().some(({ declaration }) => isInModules(declaration))) {
						inspectPort(property, checker.getTypeAtLocation(property.name), expected, property);
					}
				}
			}
		} else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
			const { declaration, parameters, args } = readCall(node);
			args.forEach((written, index) => {
				const parameter = parameters[Math.min(index, parameters.length - 1)];
				if (parameter === undefined) {
					return;
				}
				const argument = ts.isSpreadElement(written) ? written.expression : written;
				if (isInModules(declaration)) {
					inspectArgument(argument, checker.getTypeOfSymbol(parameter));
				} else {
					inspectOutsideCall(node, index, argument, checker.getTypeOfSymbol(parameter), isStandard(declaration));
				}
			});
		} else if (isMember(node) && bound.get(node)?.some(value => hidesEntity(checker.getTypeAtLocation(node), value))) {
			flows.add(node);
		}
		ts.forEachChild(node, visit);
	}

	const bound = collectBoundValues();
	files.forEach(visit);
	return [...flows].map(node => ({
		file: path.relative(sourceRoot, fileOf(node)).split(path.sep).join('/'),
		line: node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1,
	}));
}

/** Compares the flows with the registered count of each file. */
export function checkEntityFlow(flows: EntityFlow[], registered: Record<string, number>) {
	const messages: string[] = [];
	for (const file of new Set(flows.map(flow => flow.file))) {
		const lines = flows.filter(flow => flow.file === file).map(flow => flow.line);
		const allowed = registered[file] ?? 0;
		if (lines.length > allowed) {
			const count = allowed === 0 ? '' : `。例外の一覧の登録は${allowed}件で、今は${lines.length}件です`;
			messages.push(`${file}:${lines.join('、')}: Entity の値を、\`modules\` の関数かポートへ渡しています。項目を書いた業務の型に写してください${count}${explain(rules.entityFlow.rules)}`);
		}
	}
	return { messages, violations: flows.map((flow): Violation => ({ path: ['entityFlow', flow.file], counted: true })) };
}

/** Without an Entity class the flows of its rows would look like no violation. */
function readEntities(program: ts.Program) {
	const checker = program.getTypeChecker();
	const file = program.getSourceFile(entitiesFile);
	const symbol = file && checker.getSymbolAtLocation(file);
	const exports = (symbol === undefined ? [] : checker.getExportsOfModule(symbol)).map(exported => ({
		name: exported.name,
		declarations: (exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported).declarations ?? [],
	}));
	const classes = exports.flatMap(({ declarations }) => declarations).filter(ts.isClassDeclaration);
	const unread = exports.filter(({ declarations }) => declarations.length === 0).map(({ name }) => `\`${name}\``);
	if (classes.length === 0 || unread.length > 0) {
		throw new Error(`entityFlow: \`${path.relative(path.join(sourceRoot, '../../..'), entitiesFile)}\` の ${unread.join('、') || 'Entity'} を読み込めないため、検査できません。`);
	}
	return new Set<ts.Node>(classes);
}
