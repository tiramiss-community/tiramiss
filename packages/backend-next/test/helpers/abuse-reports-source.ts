/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Ajv } from 'ajv';
import { MiAbuseUserReport, MiModerationLog, MiSystemAccount, MiUser } from 'backend-upstream/entities';
import ts from 'typescript';
import forward from '../fixtures/abuse-report-forward/manifest.json' with { type: 'json' };
import retention from '../fixtures/retention/manifest.json' with { type: 'json' };
import manifest from '../fixtures/abuse-reports/manifest.json' with { type: 'json' };
import shared from '../fixtures/admin-emojis/manifest.json' with { type: 'json' };
import audit from '../fixtures/moderation-logs/manifest.json' with { type: 'json' };
import models from '../fixtures/ad-admin/manifest.json' with { type: 'json' };
import type { Queue } from 'bullmq';
import type { EntityManager } from 'typeorm';
import type { createIdCodec } from '../../src/platform/id-codec.js';
import type { MiAbuseReportFacts } from '../../src/modules/abuse-reports/public.js';
import type { createPinnedUserDetail } from './pinned-user-detail.js';

class SourceApiError extends Error {
	constructor(readonly detail: { httpStatusCode?: number; kind?: string }) {
		super();
	}
}

interface SourceActor {
	id: string;
	isSuspended?: boolean;
	isModerator?: boolean;
	isAdministrator?: boolean;
	permissions?: readonly string[];
}

function read(directory: string, name: string, sha256: string) {
	const bytes = readFileSync(new URL(`../fixtures/${directory}/${name}.ts.txt`, import.meta.url));
	if (crypto.createHash('sha256').update(bytes).digest('hex') !== sha256) {
		throw new Error(`Pinned abuse report source drift: ${name}`);
	}
	return ts.createSourceFile(`${name}.ts`, bytes.toString(), ts.ScriptTarget.Latest, true);
}

function literal(name: keyof typeof manifest.files) {
	return read('abuse-reports', name, manifest.files[name].sha256);
}

function evaluate(code: string, bindings: Record<string, unknown> = {}) {
	const output = ts.transpileModule(`(${code})`, { compilerOptions: { target: ts.ScriptTarget.ES2022, alwaysStrict: false } }).outputText;
	return new Function(...Object.keys(bindings), `return ${output}`)(...Object.values(bindings));
}

function declaration(file: ts.SourceFile, name: string) {
	return file.statements.filter(ts.isVariableStatement).flatMap(statement => statement.declarationList.declarations)
		.find(node => node.name.getText() === name)!.initializer!.getText();
}

function attachMethods(file: ts.SourceFile, names: string[], bindings: Record<string, unknown>, receiver: object) {
	const methods = file.statements.find(ts.isClassDeclaration)!.members.filter(ts.isMethodDeclaration);
	return Object.assign(receiver, evaluate(`{ ${names.map(name => methods.find(method => method.name.getText() === name)!
		.getText().replaceAll('@bindThis', '').replace(/^\s*(public |private |static )/m, '')).join(',\n')} }`, bindings));
}

const ajv = new Ajv({ useDefaults: true });
ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);

function createEndpoint(file: ts.SourceFile) {
	const constructor = file.statements.find(ts.isClassDeclaration)!.members.find(ts.isConstructorDeclaration)!;
	const call = constructor.body!.statements.find(ts.isExpressionStatement)!.expression as ts.CallExpression;
	const meta = evaluate(declaration(file, 'meta'));
	return {
		meta,
		validate: ajv.compile(evaluate(declaration(file, 'paramDef'))),
		run: evaluate(call.arguments[2].getText().replace(/^async \((.+?)\) =>/, 'async function($1)'), { meta, ApiError: SourceApiError }),
	};
}

export function createAbuseReportsSource(
	manager: EntityManager,
	ids: ReturnType<typeof createIdCodec>,
	reportId: () => string,
	userEntityService: ReturnType<typeof createPinnedUserDetail>,
	rootId: string,
) {
	const repository = manager.getRepository(MiAbuseUserReport);
	const repositoryFile = read('ad-admin', 'miRepository', models.files.miRepository.sha256);
	const abuseUserReportsRepository = repository.extend(evaluate(declaration(repositoryFile, 'miRepository')));
	const idService = {
		gen: (date?: number) => date === undefined ? reportId() : ids.newId(date),
		parse: (id: string) => ({ date: new Date(ids.createdAtFromId(id)) }),
	};
	const query = read('admin-emojis', 'QueryService', shared.files.QueryService.sha256);
	const queryService = attachMethods(query, ['makePaginationQuery'], {}, { idService });
	const awaitAllFile = read('moderation-logs', 'awaitAll', audit.files.awaitAll.sha256);
	const awaitAll = evaluate(awaitAllFile.statements.find(ts.isFunctionDeclaration)!.getText().replace('export ', ''));
	const abuseUserReportEntityService = attachMethods(literal('packer'), ['pack', 'packMany'], { awaitAll }, {
		abuseUserReportsRepository, userEntityService, idService,
	});
	const audits: Promise<void>[] = [];
	const auditWriter = attachMethods(literal('audit'), ['log'], {}, {
		moderationLogsRepository: manager.getRepository(MiModerationLog),
		idService: { gen: () => ids.newId() },
	});
	const notifications: string[] = [];
	const abuseReportService = attachMethods(literal('service'), ['report', 'update'], {}, {
		abuseUserReportsRepository,
		idService,
		moderationLogService: { log: (...args: unknown[]) => audits.push(auditWriter.log(...args)) },
		abuseReportNotificationService: {
			notifyAdminStream: () => notifications.push('adminStream'),
			notifySystemWebhook: () => notifications.push('systemWebhook'),
			notifyMail: () => notifications.push('mail'),
		},
	});
	const dependencies = { abuseUserReportsRepository, queryService, abuseUserReportEntityService, abuseReportService };
	const endpoints = { list: createEndpoint(literal('list')), update: createEndpoint(literal('update')) };
	return {
		notifications,
		save: (facts: MiAbuseReportFacts[]): Promise<unknown> => abuseReportService.report(facts),
		pack: (row: MiAbuseUserReport | string) => abuseUserReportEntityService.pack(row),
		async drainAudit() {
			await Promise.all(audits.splice(0));
		},
		async call(name: keyof typeof endpoints, input: object, actor: SourceActor | null) {
			const endpoint = endpoints[name];
			return callEndpoint(endpoint, input, actor, rootId, dependencies);
		},
	};
}

async function callEndpoint(endpoint: ReturnType<typeof createEndpoint>, input: object, actor: SourceActor | null, rootId: string, dependencies: object) {
	const access = read('admin-emojis', 'access', shared.files.access.sha256).getFullText();
	const authorize = evaluate(`async function(ep, user, token) { ${access} }`, { ApiError: SourceApiError });

	const params = structuredClone(input);
	try {
		await authorize.call({
			meta: { rootUserId: rootId },
			roleService: { getUserRoles: async () => [actor] },
		}, { meta: endpoint.meta }, actor, actor?.permissions ? { permission: actor.permissions } : null);
		if (!endpoint.validate(params)) {
			const { schemaPath: param, message: reason } = endpoint.validate.errors![0];
			return { status: 400, body: { error: {
				message: 'Invalid param.', code: 'INVALID_PARAM', kind: 'client',
				id: '3d81ceae-475f-4600-b2a8-2bc116157532', info: { param, reason },
			} } };
		}
		const body: unknown = await endpoint.run.call(dependencies, params, actor);
		return { status: body === undefined ? 204 : 200, body };
	} catch (error) {
		if (error instanceof SourceApiError) {
			const { httpStatusCode, kind = 'client', ...fields } = error.detail;
			return { status: httpStatusCode ?? (kind === 'permission' ? 403 : 400), body: { error: { ...fields, kind } } };
		}
		return { status: 500, diagnostic: error instanceof Error ? error.name : undefined, message: String(error) };
	}
}

export function createAbuseForwardSource(manager: EntityManager, selfUrl: string, rootId: string, queue: Queue) {
	const readForward = (name: keyof typeof forward.files) => read('abuse-report-forward', name, forward.files[name].sha256);
	const endpoint = createEndpoint(readForward('endpoint'));
	const localUri = (id: string) => `${selfUrl}/users/${id}`;
	const contexts = readForward('context');
	const CONTEXT = evaluate(`(() => {
		const context_iris = ${declaration(contexts, 'context_iris')};
		const extension_context_definition = ${declaration(contexts, 'extension_context_definition')};
		return ${declaration(contexts, 'CONTEXT')};
	})()`);
	const apRendererService = attachMethods(readForward('renderer'), ['renderFlag', 'addContext'], { CONTEXT, randomUUID: crypto.randomUUID }, {
		config: { url: selfUrl },
		userEntityService: { genLocalUserUri: localUri },
	});
	const ApRequestCreator = attachMethods(readForward('request'), ['createDigest'], { crypto }, {});
	const enqueues: Promise<void>[] = [];
	const enqueueFailures: unknown[] = [];
	const queueService = attachMethods(read('retention', 'queue', retention.files.queue.sha256), ['deliver'], { ApRequestCreator }, {
		config: {},
		deliverQueue: {
			add: (...args: Parameters<Queue['add']>) => {
				const work = queue.add(...args);
				enqueues.push(work.then(() => {}, error => {
					enqueueFailures.push(error);
				}));
				return work;
			},
		},
	});
	const systemAccountService = attachMethods(readForward('actor'), ['fetch'], {}, {
		cache: new Map(),
		systemAccountsRepository: manager.getRepository(MiSystemAccount),
		createCorrespondingUser: () => {
			throw new Error('Source needs a seeded system actor');
		},
	});
	const audits: Promise<void>[] = [];
	const idService = { gen: () => crypto.randomUUID().replaceAll('-', '').slice(0, 20) };
	const audit = attachMethods(literal('audit'), ['log'], {}, { moderationLogsRepository: manager.getRepository(MiModerationLog), idService });
	const abuseUserReportsRepository = manager.getRepository(MiAbuseUserReport);
	const abuseReportService = attachMethods(literal('service'), ['forward'], {}, {
		abuseUserReportsRepository,
		usersRepository: manager.getRepository(MiUser),
		systemAccountService,
		apRendererService,
		queueService,
		moderationLogService: { log: (...args: unknown[]) => audits.push(audit.log(...args)) },
	});
	return {
		enqueueFailures,
		call: (input: object, actor: SourceActor | null) => callEndpoint(endpoint, input, actor, rootId, { abuseUserReportsRepository, abuseReportService }),
		async drain() {
			await Promise.all([...enqueues.splice(0), ...audits.splice(0)]);
		},
	};
}
