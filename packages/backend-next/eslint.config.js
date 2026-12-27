/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import parser from '@typescript-eslint/parser';
import globals from 'globals';
import shared from '../shared/eslint.config.js';
import layerRules from './layer-rules/eslint-plugin.js';

export default [
	...shared,
	{ languageOptions: { globals: globals.node } },
	// Fixed upstream browser assets are vendored inputs, not Node source.
	{ ignores: ['built/**', 'assets/**'] },
	{
		files: ['**/*.ts'],
		languageOptions: {
			parser,
			globals: globals.node,
			parserOptions: {
				project: './tsconfig.test.json',
				tsconfigRootDir: import.meta.dirname,
			},
		},
	},
	{
		rules: {
			curly: ['error', 'all'],
			'@stylistic/brace-style': ['error', '1tbs', { allowSingleLine: false }],
		},
	},
	{
		files: ['src/**/*.ts', 'test/**/*.{ts,mjs}'],
		plugins: { 'layer-rules': layerRules },
		rules: Object.fromEntries(Object.keys(layerRules.rules).map((name) => [`layer-rules/${name}`, 'error'])),
	},
];
