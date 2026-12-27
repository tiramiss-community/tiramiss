/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { Ajv } from 'ajv';
import { InputInvalid } from './errors.js';

// 本家endpoint-baseと同じく、endpoint間で1つのAjvを共有し、既定値を入力へ書き込む。
const ajv = new Ajv({ useDefaults: true });
ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);

export function compileInput<T>(schema: object): (input: unknown) => T {
	const validate = ajv.compile(schema);
	return input => {
		if (!validate(input)) {
			const error = validate.errors![0];
			throw new InputInvalid(error.schemaPath, error.message!);
		}
		return input as T;
	};
}

export const idSchema = { type: 'string', format: 'misskey:id' } as const;

export const emptyInputSchema = { type: 'object', properties: {}, required: [] } as const;

export function idInputSchema(name: string) {
	return { type: 'object', properties: { [name]: idSchema }, required: [name] };
}

export const cursorProperties = {
	sinceId: idSchema,
	untilId: idSchema,
	sinceDate: { type: 'integer' },
	untilDate: { type: 'integer' },
} as const;

export function limitProperty(options: { default: number; maximum: number }) {
	return { type: 'integer', minimum: 1, maximum: options.maximum, default: options.default };
}
