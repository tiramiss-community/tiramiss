/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';

const require = createRequire(new URL('../../../../packages/backend-next/package.json', import.meta.url));
const ts = require('typescript');
const { Ajv } = require('ajv');
const upstreamCommit = '8e07cf085adf7009583d234a208e30436f020e26';
const upstreamRoot = process.env.UPSTREAM_ROOT;
assert(upstreamRoot);

const { createDataSource } = await import('../../../../packages/backend-next/built/platform/database/data-source.js');
const { MiDriveFile, MiModerationLog, MiNote, MiPage, MiUser } = await import('../../../../packages/backend-upstream/built/exports/entities.js');
const database = createDataSource(JSON.parse(readFileSync(0, 'utf8')).database);
const corpusBytes = readFileSync(new URL('corpus.json', import.meta.url));
const corpus = JSON.parse(corpusBytes);
const hash = value => createHash('sha256').update(value).digest('hex');

const manifest = [];
const cache = new Map();
const modules = new Set([
	'core/PageService.ts', 'core/ModerationLogService.ts', 'models/Page.ts', 'models/util/id.ts',
	'server/api/endpoints/pages/create.ts', 'server/api/endpoints/pages/update.ts', 'server/api/endpoints/pages/delete.ts',
	'misc/identifiable-error.ts', 'server/api/error.ts',
]);

function load(file) {
	if (cache.has(file)) {
		return cache.get(file).exports;
	}
	assert(modules.has(file), `Unexpected source dependency ${file}`);
	const sourcePath = `packages/backend/src/${file}`;
	const bytes = execFileSync('git', ['-C', upstreamRoot, 'show', `${upstreamCommit}:${sourcePath}`]);
	manifest.push({ path: sourcePath, sha256: hash(bytes) });
	const compiled = ts.transpileModule(bytes.toString(), {
		compilerOptions: { experimentalDecorators: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
	}).outputText;
	const module = { exports: {} };
	cache.set(file, module);

	function sourceRequire(name) {
		if (name === '@nestjs/common') {
			return { Injectable: () => () => {}, Inject: () => () => {} };
		}
		if (name === 'typeorm') {
			return require(name);
		}
		if (name === 'ms') {
			return duration => ({ '1hour': 3600000 })[duration];
		}
		const resolved = (name.startsWith('@/') ? name.slice(2) : path.posix.join(path.posix.dirname(file), name)).replace(/\.js$/, '.ts');
		switch (resolved) {
			case 'di-symbols.ts': return { DI: {} };
			case 'decorators.ts': return { bindThis() {} };
			case 'models/_.ts': return { MiPage, MiNote, MiUser, MiDriveFile };
			case 'models/User.ts': return { MiUser };
			case 'models/DriveFile.ts': return { MiDriveFile };
			case 'core/RoleService.ts': return { RoleService: class {} };
			case 'core/IdService.ts': return { IdService: class {} };
			case 'core/entities/PageEntityService.ts': return { PageEntityService: class {} };
			case 'server/api/endpoint-base.ts': return { Endpoint: class {
				constructor(meta, schema, handler) {
					Object.assign(this, { meta, schema, handler });
				}
			} };
			default: return load(resolved);
		}
	}

	new Function('module', 'exports', 'require', compiled)(module, module.exports, sourceRequire);
	return module.exports;
}

const faults = {
	pageInsert: ['INSERT ON page', 'TRUE'], pageUpdate: ['UPDATE ON page', 'TRUE'], pageDelete: ['DELETE ON page', 'TRUE'],
	noteUpdate: ['UPDATE ON note', 'TRUE'], noteIncrement: ['UPDATE ON note', 'NEW."pageCount" > OLD."pageCount"'], auditInsert: ['INSERT ON moderation_log', 'TRUE'],
};

function pageState(page) {
	const { id, updatedAt, ...state } = page;
	return state;
}

await database.initialize();
try {
	const pages = database.getRepository(MiPage);
	const notes = database.getRepository(MiNote);
	const users = database.getRepository(MiUser);
	const files = database.getRepository(MiDriveFile);
	const audits = database.getRepository(MiModerationLog);
	const recent = [];
	const auditErrors = [];
	let counter = 0;
	const ids = { gen: () => 'source' + ++counter };
	const { ModerationLogService } = load('core/ModerationLogService.ts');
	const moderationLog = new ModerationLogService(audits, ids);
	const { PageService } = load('core/PageService.ts');
	// Observe its normally unawaited real insert separately, including failure.
	const audit = { log(...args) {
		recent.push(moderationLog.log(...args).catch(error => {
			assert.equal(error.code, 'P0001');
			auditErrors.push(error.code);
		}));
	} };
	let afterPageInsert;
	const sourcePages = Object.assign(Object.create(pages), {
		async insertOne(row) {
			await pages.insert(row);
			await afterPageInsert?.(row.id);
			return pages.findOneByOrFail({ id: row.id });
		},
	});
	const service = new PageService(database, sourcePages, notes, users, { isModerator: async user => user.id === 'moderator' }, audit, ids);
	const pack = { pack: async (page, viewer) => {
		assert.equal(viewer, undefined);
		const { title, name, content, variables, script, eyeCatchingImageId, summary, font, alignCenter, hideTitleWhenPinned } = page;
		return { title, name, content, variables, script, eyeCatchingImageId, summary, font, alignCenter, hideTitleWhenPinned };
	} };
	const ajv = new Ajv({ useDefaults: true });
	ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);
	const endpoints = Object.fromEntries(Object.entries({
		create: [sourcePages, files, service, pack],
		update: [files, service],
		delete: [service],
	}).map(([operation, args]) => {
		const { default: Endpoint } = load(`server/api/endpoints/pages/${operation}.ts`);
		const instance = new Endpoint(...args);
		const { requireCredential, prohibitMoved, kind, limit } = instance.meta;
		return [operation, { metadata: { requireCredential, prohibitMoved, kind, limit }, validate: ajv.compile(instance.schema), handler: instance.handler }];
	}));

	async function reset() {
		await pages.createQueryBuilder().delete().execute();
		await audits.createQueryBuilder().delete().execute();
		// Reset persisted fixture independently of the Page service implementation.
		await pages.insert({ ...corpus.page, updatedAt: new Date(corpus.page.updatedAt) });
		await pages.insert({ ...corpus.page, updatedAt: new Date(corpus.page.updatedAt), id: 'pageb', name: 'taken', content: [] });
		for (const [id, count] of Object.entries(corpus.counts)) {
			await notes.update({ id }, { pageCount: count });
		}
	}

	const observations = [];
	for (const item of corpus.cases) {
		await reset();
		const fault = item.fail && faults[item.fail];
		if (fault) {
			await database.query(`CREATE FUNCTION page_probe_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture failure'; END $$`);
			await database.query(`CREATE TRIGGER page_probe_failure BEFORE ${fault[0]} FOR EACH ROW WHEN (${fault[1]}) EXECUTE FUNCTION page_probe_failure()`);
		}
		let result;
		try {
			const { handler, validate } = endpoints[item.operation];
			const input = structuredClone(item.input);
			if (validate(input)) {
				const body = await handler(input, { id: item.actor ?? 'alice' });
				result = body === undefined ? { status: 204 } : { status: 200, body };
			} else {
				result = { status: 400, error: { code: 'INVALID_PARAM', info: { param: validate.errors[0].schemaPath, reason: validate.errors[0].message } } };
			}
		} catch (error) {
			if (error.id) {
				result = { status: 400, error: { code: error.code, id: error.id, message: error.message } };
			} else {
				assert.equal(error.code, 'P0001');
				result = { status: 500, error: { code: 'INTERNAL_ERROR' } };
			}
		} finally {
			await Promise.all(recent.splice(0));
			if (fault) {
				const table = fault[0].split(' ON ')[1];
				await database.query(`DROP TRIGGER page_probe_failure ON ${table}`);
				await database.query('DROP FUNCTION page_probe_failure()');
			}
		}
		observations.push({
			id: item.id, result,
			pages: (await pages.find({ order: { name: 'ASC', userId: 'ASC' } })).map(pageState),
			counts: Object.fromEntries((await notes.find({ order: { id: 'ASC' } })).map(({ id, pageCount }) => [id, pageCount])),
			audits: (await audits.find()).map(({ userId, type, info }) => ({ userId, type, info })),
			auditErrors: auditErrors.splice(0),
		});
	}
	async function waitOn(needle, count) {
		const deadline = Date.now() + 5000;
		while (Date.now() < deadline) {
			const rows = await database.query(
				"SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE $1",
				[`%${needle}%`],
			);
			if (rows.length >= count) {
				return;
			}
			await setTimeout(10);
		}
		throw new Error(`Expected ${count} blocked PostgreSQL statements matching ${needle}`);
	}

	async function concurrent(id, sql, overlap) {
		await reset();
		const lock = database.createQueryRunner();
		const pending = [];
		await lock.connect();
		await lock.startTransaction();
		try {
			await lock.query(sql);
			await overlap(pending);
		} finally {
			await lock.rollbackTransaction();
			await lock.release();
			await Promise.allSettled(pending);
		}
		const statuses = (await Promise.allSettled(pending)).map(result => {
			if (result.status === 'rejected') {
				assert.equal(result.reason.code, '23505');
				return 500;
			}
			return result.value === undefined ? 204 : 200;
		}).sort();
		await Promise.all(recent.splice(0));
		const auditRows = await audits.find();
		const counts = Object.fromEntries((await notes.find({ order: { id: 'ASC' } })).map(({ id, pageCount }) => [id, pageCount]));
		return { id, statuses, counts, auditCount: auditRows.length, auditContent: auditRows[0]?.info.page?.content };
	}

	const concurrency = [];
	for (const next of ['update', 'delete']) {
		concurrency.push(await concurrent(`update-${next}`, "SELECT id FROM page WHERE id = 'pagea' FOR UPDATE", async pending => {
			pending.push(endpoints.update.handler({ pageId: 'pagea', content: [{ type: 'note', note: 'notec' }] }, { id: 'alice' }));
			await waitOn('FOR NO KEY UPDATE', 1);
			const change = next === 'update' ? { content: [{ type: 'note', note: 'noteb' }] } : {};
			pending.push(endpoints[next].handler({ pageId: 'pagea', ...change }, { id: next === 'delete' ? 'moderator' : 'alice' }));
			await waitOn(next === 'delete' ? 'FOR UPDATE' : 'FOR NO KEY UPDATE', next === 'delete' ? 1 : 2);
		}));
	}
	concurrency.push(await concurrent('same-name-create', 'LOCK TABLE page IN SHARE MODE', async pending => {
		for (let i = 0; i < 2; i++) {
			const input = structuredClone(corpus.cases[0].input);
			assert(endpoints.create.validate(input));
			pending.push(endpoints.create.handler(input, { id: 'alice' }));
		}
		await waitOn('INSERT INTO "page"', 2);
	}));

	await reset();
	const firstLookup = Promise.withResolvers();
	const resume = Promise.withResolvers();
	let captured = false;
	sourcePages.findBy = async (...args) => {
		const rows = await pages.findBy(...args);
		if (!captured) {
			captured = true;
			assert.equal(rows.length, 0);
			firstLookup.resolve();
			await resume.promise;
		}
		return rows;
	};
	async function create() {
		const input = structuredClone(corpus.cases[0].input);
		assert(endpoints.create.validate(input));
		return endpoints.create.handler(input, { id: 'alice' });
	}
	const delayed = create().then(
		() => ({ status: 200 }),
		error => ({ status: error.id ? 400 : 500, error: { code: error.code, id: error.id, message: error.message } }),
	);
	try {
		await Promise.race([
			firstLookup.promise,
			delayed.then(result => {
				throw new Error(`First request finished before the lookup: ${JSON.stringify(result)}`);
			}),
		]);
		await create();
	} finally {
		resume.resolve();
		await delayed;
		delete sourcePages.findBy;
	}
	const rejected = await delayed;
	const counts = Object.fromEntries((await notes.find({ order: { id: 'ASC' } })).map(({ id, pageCount }) => [id, pageCount]));
	concurrency.push({
		id: 'same-name-between-lookups', statuses: [200, rejected.status], counts,
		pageCount: await pages.countBy({ name: corpus.cases[0].input.name, userId: 'alice' }),
		auditCount: await audits.count(), error: rejected.error,
	});

	await reset();
	const inserted = Promise.withResolvers();
	const resumeInsert = Promise.withResolvers();
	afterPageInsert = async id => {
		inserted.resolve(id);
		await resumeInsert.promise;
	};
	const initialContent = [{ type: 'note', note: 'notea' }];
	const updatedContent = [{ type: 'note', note: 'noteb' }];
	const input = { ...structuredClone(corpus.cases[0].input), content: initialContent };
	assert(endpoints.create.validate(input));
	const creating = endpoints.create.handler(input, { id: 'alice' });
	let pageId;
	try {
		pageId = await Promise.race([
			inserted.promise,
			creating.then(() => {
				throw new Error('Create finished before the insert checkpoint');
			}),
		]);
		const updated = await endpoints.update.handler({ pageId, content: updatedContent }, { id: 'alice' });
		assert.equal(updated, undefined);
	} finally {
		resumeInsert.resolve();
		await Promise.allSettled([creating]);
		afterPageInsert = undefined;
	}
	concurrency.push({
		id: 'create-update-after-insert',
		statuses: [200, 204],
		counts: Object.fromEntries((await notes.find({ order: { id: 'ASC' } })).map(({ id, pageCount }) => [id, pageCount])),
		auditCount: await audits.count(),
		responseContent: (await creating).content,
		storedContent: (await pages.findOneByOrFail({ id: pageId })).content,
	});

	const metadata = Object.fromEntries(Object.entries(endpoints).map(([name, endpoint]) => [name, endpoint.metadata]));
	process.stdout.write(JSON.stringify({ upstreamCommit, corpusSha256: hash(corpusBytes), manifest, metadata, cases: observations, concurrency }, null, 2) + '\n');
} finally {
	await database.destroy();
}
