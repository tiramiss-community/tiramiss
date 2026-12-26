/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import path from 'node:path';
import ts from 'typescript';
import { explain, rowMethods, rules, sourceRoot } from '../../../layer-rules/eslint-plugin.js';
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
	const assigned = collectAssignedValues();

	/** The values assigned to each variable after its declaration. */
	function collectAssignedValues() {
		const values = new Map<ts.Node, ts.Expression[]>();
		const collect = (node: ts.Node) => {
			if (isAssignment(node) && ts.isIdentifier(node.left)) {
				const variable = declarationOf(checker.getSymbolAtLocation(node.left));
				if (variable !== undefined) {
					values.set(variable, [...values.get(variable) ?? [], node.right]);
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

	const isStandard = (node: ts.Node | undefined) => node !== undefined && program.isSourceFileDefaultLibrary(node.getSourceFile());

	/**
	 * The expression and what it takes its value from, so that an assertion or an annotated variable does not
	 * hide a row. A variable takes the values of all its assignments, whatever their order. A variable or a
	 * collection whose own type shows the Entity hides nothing, so that the type where it is used decides.
	 */
	function sourcesOf(expression: ts.Expression, visited = new Set<ts.Node>()): ts.Expression[] {
		const next = (...children: ts.Expression[]) => [expression, ...children.flatMap(child => sourcesOf(child, visited))];
		if (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isTypeAssertionExpression(expression)
			|| ts.isSatisfiesExpression(expression) || ts.isNonNullExpression(expression) || ts.isAwaitExpression(expression)) {
			return next(expression.expression);
		}
		if (ts.isConditionalExpression(expression)) {
			return next(expression.whenTrue, expression.whenFalse);
		}
		if (ts.isCallExpression(expression) && ts.isPropertyAccessExpression(expression.expression)
			&& rowMethods.includes(expression.expression.name.text) && isStandard(checker.getResolvedSignature(expression)?.declaration)) {
			const receiver = expression.expression.expression;
			return holdsEntity(checker.getTypeAtLocation(receiver)) ? [expression] : next(receiver);
		}
		if (isAssignment(expression) && ts.isIdentifier(expression.left)) {
			return next(expression.left);
		}
		if (ts.isBinaryExpression(expression)) {
			switch (expression.operatorToken.kind) {
				case ts.SyntaxKind.QuestionQuestionToken:
				case ts.SyntaxKind.BarBarToken:
					return next(expression.left, expression.right);
				case ts.SyntaxKind.AmpersandAmpersandToken:
					return next(expression.right);
			}
		}
		// After a check for null, the row the variable was read from is not there.
		const isEmpty = () => (checker.getNonNullableType(checker.getTypeAtLocation(expression)).flags & ts.TypeFlags.Never) !== 0;
		if (ts.isIdentifier(expression) && !isEmpty()) {
			const declaration = declarationOf(checker.getSymbolAtLocation(expression));
			if (declaration !== undefined && !visited.has(declaration) && !holdsEntity(checker.getTypeAtLocation(declaration))) {
				visited.add(declaration);
				const initial = ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined ? [declaration.initializer] : [];
				return next(...initial, ...assigned.get(declaration) ?? []);
			}
		}
		return [expression];
	}

	/** The values written inside object and array literals and in the callbacks of `map` and `then`. */
	function innerValues(expression: ts.Expression): ts.Expression[] {
		if (ts.isObjectLiteralExpression(expression)) {
			return expression.properties.flatMap(property => ts.isPropertyAssignment(property) ? [property.initializer]
				: ts.isShorthandPropertyAssignment(property) ? [property.name]
				: ts.isSpreadAssignment(property) ? [property.expression] : []);
		}
		if (ts.isArrayLiteralExpression(expression)) {
			return expression.elements.map(element => ts.isSpreadElement(element) ? element.expression : element);
		}
		if (ts.isCallExpression(expression) && ts.isPropertyAccessExpression(expression.expression) && ['map', 'flatMap', 'then'].includes(expression.expression.name.text)
			&& isStandard(checker.getResolvedSignature(expression)?.declaration)) {
			return expression.arguments.flatMap(argument => isFunctionNode(argument) ? returnExpressions(argument) : []);
		}
		return [];
	}

	const passesEntity = (expression: ts.Expression, visited = new Set<ts.Node>()): boolean => sourcesOf(expression, visited)
		.some(source => holdsEntity(checker.getTypeAtLocation(source)) || innerValues(source).some(value => passesEntity(value, visited)));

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
		for (const source of value !== undefined && ts.isExpression(value) ? sourcesOf(value) : []) {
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
		return returned && (checker.getAwaitedType(returned) ?? returned);
	};

	/** Returns whether the function itself returns an Entity. */
	function inspectFunction(node: FunctionNode, expected: ts.Type | undefined): boolean {
		const returned = returnExpressions(node);
		const returnsEntity = returned.some(expression => passesEntity(expression));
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

	function inspectPort(declaration: ts.Declaration | undefined, type: ts.Type, expected: ts.Type, place: ts.Node) {
		const implementation = implementationOf(declaration);
		if (isInModules(implementation ?? declaration)) {
			return;
		}
		const isCounted = implementation !== undefined && isOutsideModules(implementation) && inspectFunction(implementation, returnTypeOf(expected));
		// A generic function returns an Entity only where it is used with one.
		if (!isCounted && type.getCallSignatures().some(signature => holdsEntity(signature.getReturnType()))) {
			flows.add(declaration !== undefined && isOutsideModules(declaration) ? declaration : place);
		}
	}

	/** Compares member by member, because an object literal as a whole is not assignable once it has a member too many. */
	const fits = (given: ts.Type, shape: ts.Type) => checker.getPropertiesOfType(shape).every(member => {
		const property = checker.getPropertyOfType(given, member.name);
		return property === undefined
			? (member.flags & ts.SymbolFlags.Optional) !== 0
			: checker.isTypeAssignableTo(checker.getTypeOfSymbol(property), checker.getTypeOfSymbol(member));
	});

	/** Inspects the members that `modules` declared. The other members of a shared object do not reach it through a type. */
	function inspectMembers(type: ts.Type, expected: ts.Type, place: ts.Node, ancestors: ts.Type[] = []) {
		const target = checker.getNonNullableType(expected);
		const source = checker.getNonNullableType(type);
		if (source.isUnion() || target.isUnion()) {
			const shapes = target.isUnion() ? target.types : [target];
			for (const given of source.isUnion() ? source.types : [source]) {
				// A port of a shape the value does not have is never called. A flag typed as boolean fits no shape
				// alone, so that the value can have any of them.
				const matching = shapes.filter(shape => fits(given, shape));
				(matching.length > 0 ? matching : shapes).forEach(shape => inspectMembers(given, shape, place, ancestors));
			}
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
				inspectPort(property.valueDeclaration ?? property.declarations?.[0], memberType, checker.getTypeOfSymbol(member), place);
			} else {
				inspectMembers(memberType, checker.getTypeOfSymbol(member), place, [...ancestors, target]);
			}
		}
	}

	function inspectPorts(expression: ts.Expression, expected: ts.Type, place: ts.Node) {
		for (const source of sourcesOf(expression)) {
			const type = checker.getTypeAtLocation(source);
			inspectMembers(checker.getAwaitedType(type) ?? type, expected, place);
		}
	}

	function inspectArgument(argument: ts.Expression, parameter: ts.Type) {
		const type = checker.getNonNullableType(checker.getTypeAtLocation(argument));
		if (passesEntity(argument)) {
			flows.add(argument);
		}
		if (type.getCallSignatures().length > 0) {
			inspectPort(implementationOf(argument), type, parameter, argument);
		} else {
			inspectPorts(argument, parameter, argument);
		}
	}

	/** While the type still shows the Entity, the row can be found where it is passed on. */
	const hidesEntity = (type: ts.Type, value: ts.Expression) => holds(type, isInModules) && !holdsEntity(type) && passesEntity(value);

	/** Inspects a call of a function declared outside `modules`. */
	function inspectOutsideCall(callee: ts.Expression, argument: ts.Expression, parameter: ts.Type, isStandardCall: boolean) {
		const receiver = isStandardCall && ts.isPropertyAccessExpression(callee) ? callee.expression : undefined;
		const received = checker.getNonNullableType(parameter).getCallSignatures().flatMap(signature => signature.parameters);
		const isCallback = sourcesOf(argument).some(source => checker.getTypeAtLocation(source).getCallSignatures()
			.some(({ declaration, parameters }) => isInModules(declaration)
				&& received.slice(0, parameters.length).map(value => checker.getTypeOfSymbol(value))
					.some(value => holdsEntity(value) || (receiver !== undefined && hidesEntity(value, receiver)))));
		if (isCallback || (isStandardCall && hidesEntity(parameter, argument))) {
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
			return hidesRow(type) ? checker.getAwaitedType(type) ?? type : undefined;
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
		const member = type && checker.getPropertyOfType(checker.getNonNullableType(type), name.getText().replace(/^['"]|['"]$/g, ''));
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
			const signature = checker.getResolvedSignature(node);
			const declaration = signature?.declaration;
			node.arguments?.forEach((written, index) => {
				const parameter = signature?.parameters[Math.min(index, signature.parameters.length - 1)];
				if (parameter === undefined) {
					return;
				}
				const argument = ts.isSpreadElement(written) ? written.expression : written;
				if (isInModules(declaration)) {
					inspectArgument(argument, checker.getTypeOfSymbol(parameter));
				} else {
					inspectOutsideCall(node.expression, argument, checker.getTypeOfSymbol(parameter), isStandard(declaration));
				}
			});
		} else if (isAssignment(node) && !ts.isIdentifier(node.left) && hidesEntity(checker.getTypeAtLocation(node.left), node.right)) {
			flows.add(node);
		}
		ts.forEachChild(node, visit);
	}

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
