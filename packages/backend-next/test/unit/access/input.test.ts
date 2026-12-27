/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test } from 'vitest';
import { InputInvalid } from '../../../src/modules/access/errors.js';
import { compileInput, cursorProperties, emptyInputSchema, idInputSchema, idSchema, limitProperty } from '../../../src/modules/access/input.js';

function rejection(read: (input: unknown) => unknown, input: unknown) {
	try {
		read(input);
	} catch (error) {
		expect(error).toBeInstanceOf(InputInvalid);
		const { param, reason } = error as InputInvalid;
		return { param, reason };
	}
	throw new Error('Expected the input to be rejected');
}

describe('idSchema', () => {
	const read = compileInput({ type: 'object', properties: { ids: { type: 'array', items: idSchema }, folderId: { ...idSchema, nullable: true, default: null } } });

	test('can be nested and extended', () => {
		expect(read({ ids: ['a1', 'B2'] })).toEqual({ ids: ['a1', 'B2'], folderId: null });
		expect(rejection(read, { ids: ['a', ''] })).toEqual({ param: '#/properties/ids/items/format', reason: 'must match format "misskey:id"' });
	});
});

describe('emptyInputSchema', () => {
	const read = compileInput(emptyInputSchema);

	test('accepts any object and leaves it unchanged', () => {
		expect(read({})).toEqual({});
		expect(read({ unknown: 1 })).toEqual({ unknown: 1 });
	});

	test.each([[undefined], [null], [[]], ['']])('rejects %j', input => {
		expect(rejection(read, input)).toEqual({ param: '#/type', reason: 'must be object' });
	});
});

describe('idInputSchema', () => {
	const readNote = compileInput(idInputSchema('noteId'));
	const readUser = compileInput(idInputSchema('userId'));

	test('requires the named ID', () => {
		expect(readNote({ noteId: 'abc' })).toEqual({ noteId: 'abc' });
		expect(readUser({ userId: 'abc' })).toEqual({ userId: 'abc' });
		expect(rejection(readUser, { noteId: 'abc' })).toEqual({ param: '#/required', reason: 'must have required property \'userId\'' });
	});

	test.each([
		[{}, '#/required', 'must have required property \'noteId\''],
		[{ noteId: null }, '#/properties/noteId/type', 'must be string'],
		[{ noteId: 1 }, '#/properties/noteId/type', 'must be string'],
		[{ noteId: '' }, '#/properties/noteId/format', 'must match format "misskey:id"'],
		[{ noteId: 'a-b' }, '#/properties/noteId/format', 'must match format "misskey:id"'],
	])('rejects %j', (input, param, reason) => {
		expect(rejection(readNote, input)).toEqual({ param, reason });
	});
});

describe('paging properties', () => {
	const read = compileInput({
		type: 'object',
		properties: { limit: limitProperty({ default: 10, maximum: 100 }), ...cursorProperties },
		required: [],
	});

	test('accepts the cursors and fills in only the limit', () => {
		expect(read({})).toEqual({ limit: 10 });
		const cursors = { sinceId: 'a', untilId: 'b', sinceDate: 0, untilDate: -1 };
		expect(read({ ...cursors, limit: 1 })).toEqual({ ...cursors, limit: 1 });
		expect(read({ limit: 100 })).toEqual({ limit: 100 });
	});

	test.each([
		[{ limit: 0 }, '#/properties/limit/minimum', 'must be >= 1'],
		[{ limit: 101 }, '#/properties/limit/maximum', 'must be <= 100'],
		[{ limit: 1.5 }, '#/properties/limit/type', 'must be integer'],
		[{ limit: null }, '#/properties/limit/type', 'must be integer'],
		[{ sinceId: '!' }, '#/properties/sinceId/format', 'must match format "misskey:id"'],
		[{ untilId: null }, '#/properties/untilId/type', 'must be string'],
		[{ sinceDate: '10' }, '#/properties/sinceDate/type', 'must be integer'],
		[{ untilDate: 1.5 }, '#/properties/untilDate/type', 'must be integer'],
	])('rejects %j', (input, param, reason) => {
		expect(rejection(read, input)).toEqual({ param, reason });
	});

	test('reports the earliest invalid cursor in the upstream order', () => {
		const invalid = { untilDate: '', sinceDate: '', untilId: '!', sinceId: '!' };
		const reported = [];
		for (const name of ['sinceId', 'untilId', 'sinceDate', 'untilDate'] as const) {
			reported.push(rejection(read, invalid).param.split('/')[2]);
			delete (invalid as Partial<typeof invalid>)[name];
		}
		expect(reported).toEqual(['sinceId', 'untilId', 'sinceDate', 'untilDate']);
	});
});

test('schemas that share the parts keep their own defaults and do not change the parts', () => {
	const before = structuredClone({ idSchema, emptyInputSchema, cursorProperties });
	const compile = (limit: { default: number; maximum: number }) => compileInput({
		type: 'object', properties: { ...cursorProperties, limit: limitProperty(limit) }, required: [],
	});
	const reads = [compile({ default: 5, maximum: 100 }), compile({ default: 30, maximum: 500 })];
	const empties = [compileInput(emptyInputSchema), compileInput(emptyInputSchema)];

	expect(reads.map(read => read({}))).toEqual([{ limit: 5 }, { limit: 30 }]);
	expect(rejection(reads[0], { limit: 101 }).param).toBe('#/properties/limit/maximum');
	expect(reads[1]({ limit: 500 })).toEqual({ limit: 500 });
	expect(rejection(empties[0], null).param).toBe('#/type');
	expect(empties[1]({})).toEqual({});
	expect({ idSchema, emptyInputSchema, cursorProperties }).toEqual(before);
});
