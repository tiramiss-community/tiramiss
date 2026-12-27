/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { existsSync, globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { exceptions, sourceRoot } from '../../../layer-rules/eslint-plugin.js';
import { createProgram, findStaleExceptions, lint } from './lint.js';
import type { Violation } from '../../../layer-rules/eslint-plugin.js';

const read = (file: string) => readFileSync(path.join(sourceRoot, file), 'utf8');

test('every registered exception still has its violation', () => {
	const violations: Violation[] = [];

	for (const file of globSync('**/*.ts', { cwd: sourceRoot }).map(name => name.split(path.sep).join('/'))) {
		violations.push(...lint(['layers.allow', 'publicEntry', 'moduleDirections', 'entity', 'bannedPackages'], file, read(file)).violations);
	}

	for (const file of Object.keys(exceptions.testImports).map(name => `../${name}`).filter(name => existsSync(path.join(sourceRoot, name)))) {
		violations.push(...lint('testImports', file, read(file)).violations);
	}

	// Type checking is slow, and a file without a registration cannot make one stale.
	const typedChecks = ['connectionMembers', 'returningRows'] as const;
	const typed = typedChecks.flatMap(check => Object.keys(exceptions[check])).filter(file => existsSync(path.join(sourceRoot, file)));
	const program = createProgram(typed);
	for (const file of typed) {
		violations.push(...lint([...typedChecks], file, read(file), { program }).violations);
	}

	// cycles.test.ts and entity-flow.test.ts look for their own stale exceptions, because they read the whole of src for their checks.
	const { cycles: _cycles, entityFlow: _entityFlow, ...linted } = exceptions;
	expect(findStaleExceptions(linted, violations)).toEqual([]);
}, 60000);

test('a registration without a violation, a duplicate and a changed count are stale', () => {
	const counted = { path: ['connectionMembers', 'composition/a.ts', 'typeorm', 'update'], counted: true };
	const violations = [{ path: ['entity', 'composition/a.ts', 'typeorm'], counted: false }, counted, counted];
	const registered = (entity: string[], update: number) => ({
		entity: { 'composition/a.ts': entity },
		connectionMembers: { 'composition/a.ts': { typeorm: { update } } },
	});

	expect(findStaleExceptions(registered(['typeorm'], 2), violations)).toEqual([]);
	expect(findStaleExceptions(registered(['typeorm', 'backend-upstream'], 2), violations)).toEqual(['entity > composition/a.ts > backend-upstream: no such violation']);
	expect(findStaleExceptions(registered(['typeorm', 'typeorm'], 2), violations)).toEqual(['entity > composition/a.ts > typeorm: registered twice']);
	expect(findStaleExceptions(registered(['typeorm'], 3), violations)).toEqual(['connectionMembers > composition/a.ts > typeorm > update: registered 3, found 2']);
	expect(findStaleExceptions(registered(['typeorm'], 1), violations)).toEqual(['connectionMembers > composition/a.ts > typeorm > update: registered 1, found 2']);
	for (const update of [0, -1]) {
		expect(findStaleExceptions({ connectionMembers: { 'composition/a.ts': { typeorm: { update } } } }, [])).toEqual([`connectionMembers > composition/a.ts > typeorm > update: registered ${update}, which admits nothing`]);
	}
});
