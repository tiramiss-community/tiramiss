/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { DataSource } from 'typeorm';
import { expect, test, vi } from 'vitest';
import { entities } from 'backend-upstream/entities';
import { createPageWriteStore } from '../../../src/platform/database/page-write.js';
import { createPageStore, migratePageContent } from '../../../src/platform/database/pages.js';
import type { PageBlock } from '../../../src/modules/page/public.js';

type StoredRow = Record<string, unknown> & { id: string; content: unknown };
type Statement = { sql: string; parameters: unknown[] };

const legacy = [{ type: 'section', children: [{ type: 'input', inputType: 'number', default: '12px' }] }];
const migrated = [{ type: 'section', children: [{ type: 'numberInput', inputType: 'number', default: 12 }] }];

function storedRow(id: string, content: unknown): StoredRow {
	return {
		id, content, userId: 'alice', updatedAt: new Date(0), title: id, name: id, summary: null, hideTitleWhenPinned: false, alignCenter: false,
		font: 'serif', variables: [], script: '', eyeCatchingImageId: null, visibility: 'specified', visibleUserIds: ['bob'], likedCount: 0,
	};
}

/** Answers every SELECT with the stored rows and records the SQL that TypeORM would send to PostgreSQL. */
async function fixture(rows: StoredRow[], onUpdate: (statement: Statement) => Promise<void> = async () => {}) {
	const source = new DataSource({ type: 'postgres', entities });
	await (source as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();
	const statements: Statement[] = [];
	const createQueryRunner = source.createQueryRunner.bind(source);
	vi.spyOn(source, 'createQueryRunner').mockImplementation(mode => {
		const runner = createQueryRunner(mode);
		vi.spyOn(runner, 'query').mockImplementation(async (sql, parameters) => {
			const statement = { sql, parameters: (parameters ?? []) as unknown[] };
			statements.push(statement);
			if (sql.startsWith('UPDATE')) {
				await onUpdate(statement);
			}
			const records = !sql.startsWith('SELECT') ? [] : rows.map(row => Object.fromEntries(
				[...sql.matchAll(/"(\w+)"\."(\w+)" AS "(\w+)"/g)].map(([, alias, column, name]) => [name, alias === 'like' ? `like-${row.id}` : row[column]]),
			));
			return { records, raw: records, affected: 1 };
		});
		return runner;
	});
	const failures: unknown[][] = [];
	const logger = { info() {}, error: (...entry: unknown[]) => {
		failures.push(entry);
	} };
	const store = createPageStore(source.manager, logger, { url: 'https://local', mediaProxy: 'https://local/proxy', externalMediaProxyEnabled: false, createdAtFromId: () => 0 });
	const writeStore = createPageWriteStore(source, { createdAtFromId: () => 0, newId: () => 'audit' });
	return { store, writeStore, failures, statements, updates: () => statements.filter(({ sql }) => sql.startsWith('UPDATE')) };
}

test('migrates nested legacy inputs without changing the original, preserving falsy defaults and unknown input types', () => {
	const content = [{ type: 'section', children: [
		{ type: 'input', inputType: 'number', default: '12abc' }, { type: 'input', inputType: 'text' },
		{ type: 'input', inputType: 'unknown' }, { type: 'input', inputType: 'number', default: '' },
	] }];
	const original = structuredClone(content);
	expect(migratePageContent(content)).toEqual({ migrated: true, content: [{ type: 'section', children: [
		{ type: 'numberInput', inputType: 'number', default: 12 }, { type: 'textInput', inputType: 'text' },
		{ type: 'input', inputType: 'unknown' }, { type: 'numberInput', inputType: 'number', default: '' },
	] }] });
	expect(content).toEqual(original);
	expect(migratePageContent(migrated)).toEqual({ migrated: false, content: migrated });
});

test('keeps values of an unexpected shape and still migrates the blocks around them', () => {
	const malformed = [null, 5, 'input', ['input'], { type: 'section', children: 'abc' }, { type: 'section', children: { type: 'input' } }, { type: 'section', children: 3 }];
	const content = [...malformed, { type: 'section', children: [null, { type: 'input', inputType: 'text' }] }] as PageBlock[];
	expect(migratePageContent(content).content).toEqual([
		...malformed, { type: 'section', children: [null, { type: 'textInput', inputType: 'text' }] },
	]);
});

test.each([
	['12\u0000', 12],
	['\u000012', null],
	[['12\u0000'], 12],
	['12\ud800', 12],
	['\ud800', null],
	['abc', null],
	[{ toString: 1 }, { toString: 1 }],
])('the legacy number default %j is saved as %j', (value, saved) => {
	const { content } = migratePageContent([{ type: 'input', inputType: 'number', default: value }]);
	expect(JSON.parse(JSON.stringify(content))).toEqual([{ type: 'numberInput', inputType: 'number', default: saved }]);
});

test('migrates a block nested too deeply for structuredClone', () => {
	const depth = 2000;
	const content = JSON.parse(`${'[{"type":"section","children":'.repeat(depth)}[{"type":"input","inputType":"text"}]${'}]'.repeat(depth)}`) as PageBlock[];
	expect(JSON.stringify(migratePageContent(content).content)).toContain('[{"type":"textInput","inputType":"text"}]');
});

test('drops nesting too deep for JSON.stringify when it is inside a legacy number default', () => {
	const depth = 100000;
	const content = JSON.parse(`[{"type":"input","inputType":"number","default":${'{"0":'.repeat(depth)}1${'}'.repeat(depth)}}]`) as PageBlock[];
	expect(JSON.stringify(migratePageContent(content).content)).toBe('[{"type":"numberInput","inputType":"number","default":null}]');
});

test('a display read waits for the write-back, which requires the stored content to be unchanged', async () => {
	let release!: () => void;
	const f = await fixture([storedRow('page', legacy)], () => new Promise(resolve => {
		release = resolve;
	}));
	let finished = false;
	const reading = f.store.findPage({ pageId: 'page' }).finally(() => {
		finished = true;
	});
	await vi.waitFor(() => expect(f.updates()).toHaveLength(1));
	await new Promise(resolve => {
		setImmediate(resolve);
	});
	expect(finished).toBe(false);
	release();
	expect(await reading).toMatchObject({ id: 'page', content: migrated });

	const [{ sql, parameters }] = f.updates();
	expect(sql.replace(/\$\d+/g, parameter => JSON.stringify(parameters[Number(parameter.slice(1)) - 1]))).toBe(
		`UPDATE "page" SET "content" = CAST(${JSON.stringify(JSON.stringify(migrated))} AS jsonb) WHERE "id" = "page" AND "content" = CAST(${JSON.stringify(JSON.stringify(legacy))} AS jsonb)`,
	);
	expect(f.failures).toEqual([]);
});

test('a failed write-back is logged and the read returns the migrated content', async () => {
	const error = Error('write failed');
	const f = await fixture([storedRow('page', legacy)], async () => {
		throw error;
	});
	expect(await f.store.findPage({ pageId: 'page' })).toMatchObject({ content: migrated });
	expect(f.failures).toEqual([['page.content-write-failed', { error, pageId: 'page' }]]);
});

test.each(['listPages', 'listLikes'] as const)('%s waits for every write-back even when one fails, and leaves current pages alone', async operation => {
	const finished: unknown[] = [];
	const f = await fixture([storedRow('first', legacy), storedRow('current', migrated), storedRow('second', legacy)], async ({ parameters }) => {
		if (parameters.includes('first')) {
			throw Error('write failed');
		}
		await new Promise(resolve => {
			setTimeout(resolve, 10);
		});
		finished.push('second');
	});
	const pages = operation === 'listPages'
		? await f.store.listPages({ featured: true, publicOnly: true, limit: 10, pagination: { order: 'DESC' } })
		: (await f.store.listLikes('bob', 10, { order: 'DESC' })).map(like => like.page);
	expect(finished).toEqual(['second']);
	expect(pages.map(({ id, content }) => ({ id, content }))).toEqual(['first', 'current', 'second'].map(id => ({ id, content: migrated })));
	expect(f.updates()).toHaveLength(2);
	expect(f.failures).toHaveLength(1);
});

test('the read for likes selects only the page ID and its author', async () => {
	const f = await fixture([storedRow('page', legacy)]);
	expect(await f.store.findPageOwner('page')).toEqual({ id: 'page', userId: 'alice' });
	expect(f.statements).toHaveLength(1);
	expect(f.statements[0].sql).not.toContain('content');
});

test('creation saves migrated content and does not write it again', async () => {
	const f = await fixture([storedRow('page', migrated)]);
	const { visibility: _visibility, visibleUserIds: _visibleUserIds, likedCount: _likedCount, ...page } = storedRow('page', legacy);
	expect(await f.writeStore.insert(page as unknown as Parameters<typeof f.writeStore.insert>[0])).toMatchObject({ content: migrated });
	const [insert] = f.statements.filter(({ sql }) => sql.startsWith('INSERT'));
	expect(insert.parameters).toContain(JSON.stringify(migrated));
	expect(insert.parameters).not.toContain(JSON.stringify(legacy));
	expect(f.updates()).toEqual([]);
});

test('update saves migrated content only when content is given', async () => {
	const f = await fixture([]);
	await f.writeStore.transactions.run(async transaction => {
		await transaction.update('page', { updatedAt: new Date(0), content: legacy });
		await transaction.update('page', { updatedAt: new Date(0), title: 'Changed', content: undefined });
	});
	const [withContent, withoutContent] = f.updates();
	expect(withContent.parameters).toContain(JSON.stringify(migrated));
	expect(withoutContent.sql).toBe('UPDATE "page" SET "updatedAt" = $1, "title" = $2 WHERE "id" = $3');
});

test('locked reads return migrated content without writing it, and deletion also returns the row as stored for the audit', async () => {
	const f = await fixture([storedRow('page', legacy)]);
	await f.writeStore.transactions.run(async transaction => {
		const updating = await transaction.lockForUpdate('page');
		expect(updating).toMatchObject({ id: 'page', content: migrated });
		expect(updating).not.toHaveProperty('visibility');
		expect(await transaction.lockForDelete('page')).toEqual({
			page: { ...updating, content: migrated },
			auditPage: { ...updating, content: legacy, visibility: 'specified', visibleUserIds: ['bob'] },
		});
	});
	expect(f.updates()).toEqual([]);
	expect(f.statements.filter(({ sql }) => sql.startsWith('SELECT')).map(({ sql }) => sql.match(/FOR .*$/)?.[0])).toEqual(['FOR NO KEY UPDATE', 'FOR UPDATE']);
});
