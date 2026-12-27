/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { rules, sourceRoot } from '../../../layer-rules/eslint-plugin.js';
import { lint } from './lint.js';

const unresolved = '読み込み先を調べられません。文字列で書き、`createRequire` には `import.meta.url` を渡してください（規約 9.2。`docs/backend-next/layer-rules/09-checks.md`）';

const importForms: [string, (specifier: string) => string][] = [
	['import', specifier => `import { a } from '${specifier}';`],
	['type import', specifier => `import type { A } from '${specifier}';`],
	['side effect import', specifier => `import '${specifier}';`],
	['export from', specifier => `export { a } from '${specifier}';`],
	['export type from', specifier => `export type { A } from '${specifier}';`],
	['export all', specifier => `export * from '${specifier}';`],
	['dynamic import', specifier => `const a = await import('${specifier}');`],
	['dynamic import with a template', specifier => `const a = await import(\`${specifier}\`);`],
	['import in a type', specifier => `type A = import('${specifier}').A;`],
	['typeof import', specifier => `type A = typeof import('${specifier}');`],
	['require', specifier => `const a = require('${specifier}');`],
	['dynamic import with an assertion', specifier => `const a = await import('${specifier}' as const);`],
	['dynamic import with nested assertions', specifier => `const a = await import(('${specifier}' satisfies string)!);`],
	['dynamic import of a constant', specifier => `const name = '${specifier}' as const;\nconst a = await import(name);`],
	['require with an assertion', specifier => `const a = require('${specifier}' as string);`],
	['require of a constant', specifier => `const name = '${specifier}';\nfunction f() { return require(name); }`],
	['require made by createRequire', specifier => `import { createRequire } from 'node:module';\nfunction f() { const require = createRequire(import.meta.url); return require('${specifier}'); }`],
	['import require', specifier => `import a = require('${specifier}');`],
];

describe('every way of writing an import', () => {
	test.each(importForms)('%s', (_, write) => {
		expect(lint('layers.allow', 'http/a.ts', write('../platform/b.js')).messages).toHaveLength(1);
		expect(lint('layers.allow', 'http/a.ts', write('../modules/role/public.js')).messages).toEqual([]);
		expect(lint('publicEntry', 'http/a.ts', write('../modules/role/model.js')).messages).toHaveLength(1);
		expect(lint('moduleDirections', 'modules/drive/a.ts', write('../note/public.js')).messages).toHaveLength(1);
		// One form also imports `node:module`, which a leaf cannot do either.
		expect(lint('leafModules', 'modules/pagination/a.ts', write('../note/public.js')).messages.filter(message => message.includes('`modules/note/public.ts`'))).toHaveLength(1);
		expect(lint('entity', 'http/a.ts', write('typeorm')).messages).toHaveLength(1);
		expect(lint('bannedPackages', 'http/a.ts', write('ioredis')).messages).toHaveLength(1);
	});
});

test.each([
	['another name', 'import { createRequire } from \'node:module\';\nconst localRequire = createRequire(import.meta.url);\nlocalRequire'],
	['an import under another name', 'import { createRequire as makeRequire } from \'node:module\';\nconst localRequire = makeRequire(import.meta.url);\nlocalRequire'],
	['an import under another name and no name', 'import { createRequire as makeRequire } from \'node:module\';\nmakeRequire(import.meta.url)'],
	['a namespace import', 'import * as nodeModule from \'node:module\';\nconst localRequire = nodeModule.createRequire(import.meta.url);\nlocalRequire'],
	['no name', 'import { createRequire } from \'node:module\';\ncreateRequire(import.meta.url)'],
	['a type assertion', 'const localRequire = createRequire(import.meta.url) as (id: string) => unknown;\nlocalRequire'],
	['nested type assertions', 'const localRequire = <Load>(createRequire(import.meta.url)! satisfies Load);\nlocalRequire'],
	['a type assertion at the call', 'const localRequire = createRequire(import.meta.url);\n(localRequire as Load)'],
	['no name but a type assertion', '(createRequire(import.meta.url) as Load)'],
	['the path of its own file', 'const localRequire = createRequire(import.meta.filename);\nlocalRequire'],
])('a created require held under %s is checked', (_, callee) => {
	const check = (checks: string, argument: string) => lint(checks, 'modules/role/a.ts', `${callee}(${argument});`).messages;
	expect(check('layers.allow', 'name')).toHaveLength(1);
	expect(check('layers.allow', '\'../../platform/b.js\'')).toHaveLength(1);
	expect(check('entity', '\'typeorm\'')).toHaveLength(1);
	expect(check('bannedPackages', '\'typeorm\'')).toHaveLength(1);
	expect(check('publicEntry', '\'../drive/model.js\'')).toHaveLength(1);
	expect(check('publicEntry', '\'../drive/public.js\'')).toEqual([]);

	const checkTest = (specifier: string) => lint('testImports', '../test/integration/a.test.ts', `${callee}('${specifier}');`).messages;
	expect(checkTest('../../src/modules/role/model.js')).toHaveLength(1);
	expect(checkTest('../../src/modules/role/public.js')).toEqual([]);
});

test('another function imported under another name is not createRequire', () => {
	const code = 'import { create as makeRequire } from \'./loader.js\';\nconst load = makeRequire(import.meta.url);\nload(name);\nload(\'../../platform/b.js\');';
	expect(lint('layers.allow', 'modules/role/a.ts', code).messages).toEqual([]);
});

test.each([
	['another file', 'const load = createRequire(new URL(\'../../platform/database/data-source.js\', import.meta.url));\nload'],
	['a directory', 'const load = createRequire(import.meta.dirname);\nload'],
	['another file and no name', 'createRequire(base)'],
])('a require created for %s cannot follow relative paths', (_, callee) => {
	const check = (checks: string | string[], argument: string) => lint(checks, 'modules/role/a.ts', `${callee}(${argument});`).messages;
	for (const argument of ['\'./connection.js\'', '\'../../platform/b.js\'', 'name']) {
		expect(check('layers.allow', argument)).toEqual([unresolved]);
		expect(check(['publicEntry', 'entity', 'bannedPackages'], argument)).toEqual([]);
	}
	expect(check('layers.allow', '\'typeorm\'')).toEqual([]);
	expect(check('entity', '\'typeorm\'')).toHaveLength(1);
	expect(check('bannedPackages', '\'typeorm\'')).toHaveLength(1);
});

test.each([
	['resolve', 'const { resolve } = createRequire(import.meta.url);\nresolve'],
	['resolve under another name', 'const { resolve: locate } = createRequire(import.meta.url);\nlocate'],
])('%s taken from a created require loads nothing', (_, callee) => {
	for (const argument of ['name', '\'../../platform/b.js\'', '\'../drive/model.js\'', '\'typeorm\'']) {
		expect(lint(['layers.allow', 'publicEntry', 'entity', 'bannedPackages'], 'modules/role/a.ts', `${callee}(${argument});`).messages).toEqual([]);
	}
});

test('a require without an extension is checked like one with it', () => {
	expect(lint('publicEntry', 'modules/role/a.ts', 'require(\'./public\');').messages).toHaveLength(1);
	expect(lint('publicEntry', 'modules/drive/a.ts', 'require(\'../role/public\');').messages).toEqual([]);
	expect(lint('publicEntry', 'modules/drive/a.ts', 'require(\'../role/model\');').messages).toHaveLength(1);
});

describe('an import whose target cannot be determined', () => {
	test.each([
		'import(flag ? \'ioredis\' : \'typeorm\');',
		'const name = flag ? \'ioredis\' : \'typeorm\';\nimport(name);',
		'const name = flag ? \'ioredis\' : \'typeorm\';\nrequire(name);',
		'import(`./${name}.js`);',
	])('%s fails in one check only', code => {
		expect(lint('layers.allow', 'modules/role/a.ts', code, { exceptions: { layers: { allow: { 'modules/role/a.ts': ['ioredis', 'typeorm'] } } } }).messages).toEqual([unresolved]);
		expect(lint(['publicEntry', 'entity', 'bannedPackages'], 'modules/role/a.ts', code).messages).toEqual([]);
	});

	test.each(['flag ? import(\'./b.js\') : import(\'./c.js\');', 'type Entry = string;\nconst Entry = \'./b.js\';\nimport(Entry);', 'const Entry = \'./b.js\';\ntype Entry = string;\nimport(Entry);', 'require();', 'require.resolve(name);', 'const load = create(import.meta.url);\nload(name);', 'ports.require(id);'])('%s passes', code => {
		expect(lint('layers.allow', 'modules/role/a.ts', code).messages).toEqual([]);
	});
});

describe('layers.allow', () => {
	const layers = ['entrypoints', 'processes', 'composition', 'http', 'platform', 'modules', 'config', 'application'];

	test.each([
		['entrypoints', ['processes', 'composition', 'http', 'platform', 'modules', 'config', 'application']],
		['processes', ['composition', 'http', 'platform', 'modules', 'config', 'application']],
		['composition', ['http', 'platform', 'modules', 'config', 'application']],
		['http', ['modules', 'config', 'application']],
		['platform', ['modules', 'config', 'application']],
		['modules', ['application']],
		['config', ['application']],
		['application', []],
	])('%s may import only %j', (from, allowed) => {
		const passed = layers.filter(to => to !== from && lint('layers.allow', `${from}/a/b.ts`, `import type { A } from '../../${to}/c.js';`).messages.length === 0);
		expect(passed).toEqual(allowed);
		expect(lint('layers.allow', `${from}/a/b.ts`, 'import { a } from \'../c.js\';').messages).toEqual([]);
	});

	test('a directory outside the table can neither import a layer nor be imported by one', () => {
		expect(lint('layers.allow', 'shared/a.ts', 'import \'../application/b.js\';').messages).toHaveLength(1);
		expect(lint('layers.allow', 'composition/a.ts', 'import \'../shared/b.js\';').messages).toHaveLength(1);
	});

	test('the path is resolved before the layer is decided', () => {
		expect(lint('layers.allow', 'http/a.ts', 'import \'./../http/../platform/b.js?fresh\';').messages).toHaveLength(1);
		expect(lint('layers.allow', 'http/a.ts', 'import \'./platform/b.js\';').messages).toEqual([]);
	});

	test('an exception admits only the registered pair', () => {
		const exceptions = { layers: { allow: { 'platform/a.ts': ['composition/b.ts'] } } };
		const code = 'import \'../composition/b.js\';\nimport \'../composition/c.js\';';
		expect(lint('layers.allow', 'platform/a.ts', code, { exceptions }).messages).toHaveLength(1);
		expect(lint('layers.allow', 'platform/other.ts', code, { exceptions }).messages).toHaveLength(2);
	});

	test('the message tells the rule, its number and the document', () => {
		expect(lint('layers.allow', 'http/a.ts', 'import \'../platform/b.js\';').messages).toEqual([
			'`http` は `platform` を import できません。import してよい層は `modules`、`config`、`application` だけです（規約 4.13。`docs/backend-next/layer-rules/04-http.md`）',
		]);
	});
});

describe('publicEntry', () => {
	test.each([
		['another module', 'modules/drive/a.ts', '../role/public.js', 0],
		['the inside of another module', 'modules/drive/a.ts', '../role/model.js', 1],
		['another entry', 'platform/database/a.ts', '../../modules/drive/files-public.js', 1],
		['a public.ts below the module directory', 'http/a.ts', '../modules/role/nested/public.js', 1],
		['a file of its own module', 'modules/role/a.ts', './model.js', 0],
		['its own public.ts', 'modules/role/a.ts', './public.js', 1],
	])('importing %s', (_, file, specifier, count) => {
		expect(lint('publicEntry', file, `import { a } from '${specifier}';`).messages).toHaveLength(count);
	});

	test('public.ts only lists names', () => {
		expect(lint('publicEntry', 'modules/role/public.ts', 'export { a } from \'./a.js\';\nexport type { B } from \'./b.js\';').messages).toEqual([]);
		for (const code of ['export const a = 1;', 'export function a() {}', 'export type A = string;', 'import { a } from \'./a.js\';\nexport { a };', 'export * from \'./a.js\';']) {
			expect(lint('publicEntry', 'modules/role/public.ts', code).messages, code).toHaveLength(1);
		}
	});

	test('a module has public.ts and no other entry', () => {
		expect(lint('publicEntry', 'modules/no-such-module/a.ts', '').messages).toHaveLength(1);
		expect(lint('publicEntry', 'modules/role/lists-public.ts', '').messages).toHaveLength(1);
		expect(lint('publicEntry', 'modules/role/a.ts', '').messages).toEqual([]);
	});

	test('exceptions admit only the registered file or module', () => {
		const exceptions = {
			publicEntry: {
				internalImports: { 'http/a.ts': ['modules/role/model.ts'] },
				ownEntryImports: ['modules/role/a.ts'],
				otherEntries: ['modules/role/lists-public.ts'],
				missingEntries: ['no-such-module'],
				entriesWithImplementation: ['role'],
			},
		};
		const count = (file: string, code: string) => lint('publicEntry', file, code, { exceptions }).messages.length;

		expect(count('http/a.ts', 'import \'../modules/role/model.js\';\nimport \'../modules/role/other.js\';')).toBe(1);
		expect(count('modules/role/a.ts', 'import \'./public.js\';')).toBe(0);
		expect(count('modules/role/b.ts', 'import \'./public.js\';')).toBe(1);
		expect(count('modules/role/lists-public.ts', '')).toBe(0);
		expect(count('modules/role/other-public.ts', '')).toBe(1);
		expect(count('modules/no-such-module/a.ts', '')).toBe(0);
		expect(count('modules/no-other-module/a.ts', '')).toBe(1);
		expect(count('modules/role/public.ts', 'export const a = 1;')).toBe(0);
		expect(count('modules/drive/public.ts', 'export const a = 1;')).toBe(1);
	});
});

describe('moduleDirections', () => {
	test.each([
		['federation', 'note'],
		['access', 'role'],
		['drive', 'note'],
	])('%s cannot import %s', (from, to) => {
		for (const file of ['public', 'model', 'nested/a']) {
			expect(lint('moduleDirections', `modules/${from}/a.ts`, `import type { A } from '../${to}/${file}.js';`).messages, file).toHaveLength(1);
			expect(lint('moduleDirections', `modules/${from}/nested/a.ts`, `export { a } from '../../${to}/${file}.js';`).messages, file).toHaveLength(1);
		}
		expect(lint('moduleDirections', `modules/${to}/a.ts`, `import '../${from}/public.js';`).messages).toEqual([]);
		expect(lint('moduleDirections', `platform/${from}/a.ts`, `import '../../modules/${to}/public.js';`).messages).toEqual([]);
	});

	test.each(['../note-draft/public.js', './note/public.js', './note.js', '../user/public.js', '../../application/note.js', 'note/public.js'])('drive may import %s', specifier => {
		expect(lint('moduleDirections', 'modules/drive/a.ts', `import '${specifier}';`).messages).toEqual([]);
	});

	test('the table names only modules that exist', () => {
		const names = Object.entries<string[]>(rules.moduleDirections.forbidden).flat(2);
		expect(names.filter(name => !existsSync(path.join(sourceRoot, 'modules', name)))).toEqual([]);
	});

	test('an exception admits only the registered pair', () => {
		const exceptions = { moduleDirections: { 'modules/drive/a.ts': ['modules/note/public.ts'] } };
		const code = 'import \'../note/public.js\';\nimport \'../note/model.js\';';
		expect(lint('moduleDirections', 'modules/drive/a.ts', code, { exceptions }).messages).toHaveLength(1);
		expect(lint('moduleDirections', 'modules/drive/b.ts', code, { exceptions }).messages).toHaveLength(2);
	});

	test('the message tells the rule, its number and the document', () => {
		expect(lint('moduleDirections', 'modules/drive/a.ts', 'import \'../note/public.js\';').messages).toEqual([
			'`drive` は `note` を、型だけでも、`public.ts` を通しても import できません（規約 5.22。`docs/backend-next/layer-rules/05-modules.md`）',
		]);
	});
});

describe('leafModules', () => {
	const check = (file: string, specifier: string) => lint('leafModules', file, `import type { A } from '${specifier}';`).messages;

	test.each([
		['another module', '../note/public.js'],
		['another leaf', '../audit/public.js'],
		['a module whose name only starts the same', '../pagination-other/public.js'],
		['application', '../../application/a.js'],
		['another layer', '../../platform/a.js'],
		['a package', 'ajv'],
		['a built-in module', 'node:crypto'],
		['a built-in module without the prefix', 'crypto'],
		['a file outside src', '../../../test/helpers/a.js'],
	])('a leaf cannot import %s', (_, specifier) => {
		expect(check('modules/pagination/a.ts', specifier)).toHaveLength(1);
		expect(check('modules/pagination/public.ts', specifier)).toHaveLength(1);
		expect(check('modules/note/a.ts', specifier)).toEqual([]);
	});

	test('a leaf imports its own files, and other modules import the leaf', () => {
		expect(check('modules/pagination/public.ts', './a.js')).toEqual([]);
		expect(check('modules/pagination/nested/a.ts', '../b.js')).toEqual([]);
		expect(check('modules/note/a.ts', '../pagination/public.js')).toEqual([]);
	});

	test('the table names only modules that exist', () => {
		expect(rules.leafModules.modules.filter((name: string) => !existsSync(path.join(sourceRoot, 'modules', name)))).toEqual([]);
	});

	test('an exception cannot be registered', () => {
		const exceptions = { leafModules: { 'modules/pagination/a.ts': ['modules/note/public.ts'] } };
		expect(lint('leafModules', 'modules/pagination/a.ts', 'import \'../note/public.js\';', { exceptions }).messages).toHaveLength(1);
	});

	test('the message tells the rule, its number and the document', () => {
		expect(check('modules/pagination/a.ts', '../note/public.js')).toEqual([
			'葉のモジュール `pagination` は、自分の外を、型だけでも import できません。`modules/note/public.ts` を import できません（規約 5.23。`docs/backend-next/layer-rules/05-modules.md`）',
		]);
	});
});

describe('entity', () => {
	test.each([
		['platform/database/a.ts', 0],
		['platform/database/nested/a.ts', 0],
		['platform/a.ts', 1],
		['platform/database-tools/a.ts', 1],
		['entrypoints/a.ts', 1],
		['processes/a.ts', 1],
		['composition/a.ts', 1],
		['http/a.ts', 1],
		['modules/role/a.ts', 1],
		['config/a.ts', 1],
		['application/a.ts', 1],
	])('%s', (file, count) => {
		for (const specifier of ['typeorm', 'typeorm/driver/postgres/PostgresDriver.js', 'backend-upstream/entities']) {
			expect(lint('entity', file, `import type { A } from '${specifier}';`).messages, specifier).toHaveLength(count);
		}
		expect(lint('entity', file, 'import \'typeorm-extension\';').messages).toEqual([]);
	});

	test('a relative path into the package is the same import', () => {
		expect(lint('entity', 'composition/a.ts', 'import \'../../../backend-upstream/built/exports/entities.js\';').messages).toHaveLength(1);
		expect(lint('entity', 'composition/a.ts', 'import \'../../node_modules/typeorm/index.js\';').messages).toHaveLength(1);
	});

	test('an exception admits only the registered package', () => {
		const exceptions = { entity: { 'composition/a.ts': ['typeorm'] } };
		expect(lint('entity', 'composition/a.ts', 'import \'typeorm\';\nimport \'backend-upstream/entities\';', { exceptions }).messages).toHaveLength(1);
	});
});

describe('bannedPackages', () => {
	test.each([
		['modules/role/a.ts', ['hono', 'hono/cors', '@hono/node-server', 'typeorm', 'backend-upstream/entities', 'bullmq', 'ioredis', 'pg', 'ws', 'inversify', 'misskey-js']],
		['http/a.ts', ['typeorm', 'backend-upstream/entities', 'bullmq', 'ioredis', 'pg', 'ws', 'inversify', 'misskey-js']],
		['composition/a.ts', ['ioredis', 'ioredis/built/redis/RedisOptions.js', 'inversify']],
	])('%s', (file, packages) => {
		for (const specifier of packages) {
			expect(lint('bannedPackages', file, `import type { A } from '${specifier}';`).messages, specifier).toHaveLength(1);
		}
		for (const specifier of ['misskey-reversi', 'pg-types', 'node:crypto']) {
			expect(lint('bannedPackages', file, `import '${specifier}';`).messages, specifier).toEqual([]);
		}
	});

	test('http uses hono, and platform uses the drivers', () => {
		expect(lint('bannedPackages', 'http/a.ts', 'import \'hono\';\nimport \'@hono/node-server\';').messages).toEqual([]);
		expect(lint('bannedPackages', 'platform/a.ts', 'import \'ioredis\';\nimport \'bullmq\';').messages).toEqual([]);
	});

	test('an exception admits only the registered package', () => {
		const exceptions = { bannedPackages: { 'composition/a.ts': ['ioredis'] } };
		expect(lint('bannedPackages', 'composition/a.ts', 'import \'ioredis\';\nimport \'inversify\';', { exceptions }).messages).toHaveLength(1);
	});
});

describe('testImports', () => {
	const check = (file: string, code: string, exceptions = {}) => lint('testImports', `../test/${file}`, code, { exceptions }).messages;

	test.each([
		['a unit test of the module', 'unit/role/a.test.ts', '../../../src/modules/role/model.js', 0],
		['a nested unit test of the module', 'unit/role/nested/a.test.ts', '../../../../src/modules/role/model.js', 0],
		['the public.ts of its own module', 'unit/role/a.test.ts', '../../../src/modules/role/public.js', 0],
		['the public.ts of another module', 'unit/drive/a.test.ts', '../../../src/modules/role/public.js', 0],
		['a unit test of another module', 'unit/drive/a.test.ts', '../../../src/modules/role/model.js', 1],
		['a module whose name only starts the same', 'unit/role/a.test.ts', '../../../src/modules/role-other/model.js', 1],
		['a public.ts below the module directory', 'unit/drive/a.test.ts', '../../../src/modules/role/nested/public.js', 1],
		['another entry', 'unit/drive/a.test.ts', '../../../src/modules/role/lists-public.js', 1],
		['a unit test outside the module directories', 'unit/role.test.ts', '../../src/modules/role/model.js', 1],
		['a unit test of a layer', 'unit/composition/a.test.ts', '../../../src/modules/role/model.js', 1],
		['a file directly under test', 'a.test.ts', '../src/modules/role/model.js', 1],
		['a directory outside unit with the name of the module', 'integration/role/a.test.ts', '../../../src/modules/role/model.js', 1],
		['another layer', 'integration/a.test.ts', '../../src/platform/database/role-update.js', 0],
		['a package', 'integration/a.test.ts', 'typeorm', 0],
		['a test file under a directory called modules', 'integration/a.test.ts', './modules/role/model.js', 0],
	])('%s', (_, file, specifier, count) => {
		expect(check(file, `import { a } from '${specifier}';`)).toHaveLength(count);
	});

	test.each(['integration/a.test.ts', 'processes/a.test.ts', 'acceptance/a.test.ts', 'replication/a.test.ts', 'helpers/a.ts', 'fixtures/a.ts', 'helpers/a.mjs', 'fixtures/a.mjs'])('%s imports only public.ts', file => {
		expect(check(file, 'import \'../../src/modules/role/model.js\';')).toHaveLength(1);
		expect(check(file, 'import \'../../src/modules/role/public.js\';')).toEqual([]);
	});

	test.each([...importForms, ['vi.mock of an import', specifier => `vi.mock(import('${specifier}'), () => ({}));`] satisfies typeof importForms[number]])('%s', (_, write) => {
		expect(check('integration/a.test.ts', write('../../src/modules/role/model.js'))).toHaveLength(1);
		expect(check('integration/a.test.ts', write('../../src/modules/role/public.js'))).toEqual([]);
		expect(check('unit/role/a.test.ts', write('../../../src/modules/role/model.js'))).toEqual([]);
	});

	test('an import whose target cannot be determined fails', () => {
		expect(check('integration/a.test.ts', 'import(`../../src/modules/${name}/model.js`);')).toEqual([unresolved]);
	});

	test('src is outside this check, and test is outside the checks of src', () => {
		expect(lint('testImports', 'modules/drive/a.ts', 'import \'../role/model.js\';').messages).toEqual([]);
		expect(lint(['layers.allow', 'publicEntry', 'moduleDirections', 'leafModules', 'entity', 'bannedPackages', 'connectionMembers', 'clockAndRandom', 'returningRows'], '../test/unit/drive/a.test.ts', 'import \'typeorm\';\nimport \'../../../src/modules/note/model.js\';\nDate.now();').messages).toEqual([]);
	});

	test('an exception admits only the registered pair', () => {
		const exceptions = { testImports: { 'test/integration/a.test.ts': ['modules/role/model.ts'] } };
		const code = 'import \'../../src/modules/role/model.js\';\nimport \'../../src/modules/role/other.js\';';
		expect(check('integration/a.test.ts', code, exceptions)).toHaveLength(1);
		expect(check('integration/b.test.ts', code, exceptions)).toHaveLength(2);
	});

	test('the message tells the rule, its number and the document', () => {
		expect(check('integration/a.test.ts', 'import \'../../src/modules/role/model.js\';')).toEqual([
			'モジュールの内部を import できるのは、`test/unit/<モジュール名>/` の、そのモジュールのテストだけです。ほかのテストは `public.ts` だけを import できます。`modules/role/model.ts` を import できません（規約 8.2。`docs/backend-next/layer-rules/08-test.md`）',
		]);
	});
});

describe('mockPaths', () => {
	const check = (code: string, file = 'unit/a.test.ts', exceptions = {}) => lint('mockPaths', `../test/${file}`, code, { exceptions }).messages;

	test.each([
		['a string', 'vi.mock(\'../../src/platform/a.js\', () => ({}));'],
		['no factory', 'vi.mock(\'../../src/platform/a.js\');'],
		['the public.ts of a module', 'vi.mock(\'../../src/modules/role/public.js\');'],
		['a path without an extension', 'vi.mock(\'../../src/platform/a\');'],
		['a path that leaves test in a roundabout way', 'vi.mock(\'./../helpers/../../src/platform/a.js\');'],
		['a path from the package root', 'vi.mock(\'/src/platform/a.js\');'],
		['a template', 'vi.mock(`../../src/platform/a.js`);'],
		['a type assertion', 'vi.mock(\'../../src/platform/a.js\' as string);'],
		['a constant', 'const name = \'../../src/platform/a.js\';\nvi.mock(name);'],
		['a computed name', 'vi[\'mock\'](\'../../src/platform/a.js\');'],
		['type arguments', 'vi.mock<typeof import(\'../../src/platform/a.js\')>(\'../../src/platform/a.js\');'],
		['the other name of vi', 'import { vitest } from \'vitest\';\nvitest.mock(\'../../src/platform/a.js\');'],
		['vi imported under another name', 'import { vi as mocker } from \'vitest\';\nmocker.mock(\'../../src/platform/a.js\');'],
		['vi of a namespace import', 'import * as library from \'vitest\';\nlibrary.vi.mock(\'../../src/platform/a.js\');'],
	])('vi.mock cannot point to src with %s', (_, code) => {
		expect(check(code)).toHaveLength(1);
	});

	test.each([
		['an import of src', 'vi.mock(import(\'../../src/platform/a.js\'), () => ({}));'],
		['an import of src and its original', 'vi.mock(import(\'../../src/platform/a.js\'), async importOriginal => ({ ...await importOriginal() }));'],
		['a package', 'vi.mock(\'ioredis\', () => ({}));'],
		['a scoped package', 'vi.mock(\'@misskey-dev/summaly\', () => ({}));'],
		['a built-in module', 'vi.mock(\'node:os\', () => ({}));'],
		['a file under test', 'vi.mock(\'../helpers/a.js\', () => ({}));'],
		['a directory called src under test', 'vi.mock(\'./src/a.js\', () => ({}));'],
	])('vi.mock may point to %s', (_, code) => {
		expect(check(code)).toEqual([]);
	});

	test.each(['mock', 'unmock', 'doMock', 'doUnmock'])('vi.%s takes src only as an import', name => {
		expect(check(`vi.${name}('../../src/platform/a.js');`)).toEqual([
			`\`vi.${name}\` で \`src\` のファイルを指すときは、\`vi.${name}(import('…'))\` のように、\`import('…')\` で渡します。\`platform/a.ts\` のパスを文字列で書けません（規約 8.7。\`docs/backend-next/layer-rules/08-test.md\`）`,
		]);
		expect(check(`vi.${name}(import('../../src/platform/a.js'));\nvi.${name}('ioredis');\nports.${name}('../../src/platform/a.js');`)).toEqual([]);
	});

	test.each([
		['a template with an expression', 'vi.mock(`../../src/platform/${name}.js`);'],
		['a template that names a package', 'vi.mock(`@scope/${name}`);'],
		['a concatenation', 'vi.mock(\'../../src/platform/\' + name);'],
		['a loop variable', 'for (const name of [\'../../src/platform/a.js\']) {\n\tvi.doMock(name);\n}'],
		['a variable that can change', 'let name = \'ioredis\';\nvi.mock(name);'],
		['a choice of two', 'vi.mock(flag ? \'ioredis\' : \'../../src/platform/a.js\');'],
		['the result of a function', 'vi.mock(resolve(\'../../src/platform/a.js\'));'],
		['an import kept in a constant', 'const target = import(\'../../src/platform/a.js\');\nvi.mock(target);'],
		['spread arguments', 'vi.mock(...targets);'],
	])('a mock whose target cannot be read is reported with %s', (_, code) => {
		expect(check(code)).toEqual([expect.stringContaining('で差し替える先を調べられません')]);
	});

	test.each([
		['an import with a type assertion', 'vi.mock(import(\'../../src/platform/a.js\') as never);'],
		['a package kept in a constant', 'const name = \'ioredis\';\nvi.doMock(name);'],
		// 読み込み先を調べられない `import()` は、`testImports` が知らせる。
		['an import whose own target cannot be read', 'vi.mock(import(`../../src/platform/${name}.js`));'],
	])('a mock is not reported as unreadable with %s', (_, code) => {
		expect(check(code)).toEqual([]);
	});

	test('vi.doMock inside a test is checked', () => {
		expect(check('test(\'a\', async () => {\n\tusing mock = vi.doMock(\'../../src/platform/a.js\', () => ({}));\n\tawait import(\'../../src/platform/b.js\');\n});')).toHaveLength(1);
	});

	test('a mock method of something else is outside this check', () => {
		expect(check('ports.mock(\'../../src/platform/a.js\');\nmock(\'../../src/platform/a.js\');')).toEqual([]);
	});

	test.each(['integration/a.test.ts', 'processes/a.test.ts', 'helpers/a.ts', 'fixtures/a.mjs'])('%s is checked', file => {
		expect(check('vi.mock(\'../../src/platform/a.js\');', file)).toHaveLength(1);
	});

	test('src is outside this check', () => {
		expect(lint('mockPaths', 'platform/a.ts', 'vi.mock(\'./b.js\');').messages).toEqual([]);
	});

	test('an exception cannot be registered', () => {
		const exceptions = { mockPaths: { 'test/unit/a.test.ts': ['platform/a.ts'] } };
		expect(check('vi.mock(\'../../src/platform/a.js\');', 'unit/a.test.ts', exceptions)).toHaveLength(1);
	});
});

describe('clockAndRandom', () => {
	test.each(['type Date = string;', 'interface Date { a: string }'])('%s does not hide the global value', declaration => {
		expect(lint('clockAndRandom', 'modules/role/a.ts', `${declaration}\nDate.now();\nnew Date();`).messages).toHaveLength(2);
	});

	test.each(['Date.now()', 'Date?.now()', 'Date[\'now\']()', 'Date[\'now\' as const]()', 'Math[\'random\' as const]()', 'globalThis.Date.now()', 'global.Date.now()', 'new global.Date()', 'global.Math.random()', 'new Date()', 'new Date', 'new globalThis.Date()', 'Math.random()', '((now = Date.now()) => now)'])('%s is reported', code => {
		expect(lint('clockAndRandom', 'modules/role/a.ts', `const a = ${code};`).messages).toHaveLength(1);
		expect(lint('clockAndRandom', 'platform/a.ts', `const a = ${code};`).messages).toEqual([]);
	});

	test.each(['new Date(now)', 'new global.Date(now)', 'global.Math.floor(1.5)', '((global: { Date: { now(): number } }) => global.Date.now())', 'Date.parse(text)', 'Math.floor(1.5)', 'ports.clock()', '((Date: { now(): number }) => Date.now())'])('%s passes', code => {
		expect(lint('clockAndRandom', 'modules/role/a.ts', `const a = ${code};`).messages).toEqual([]);
	});
});
