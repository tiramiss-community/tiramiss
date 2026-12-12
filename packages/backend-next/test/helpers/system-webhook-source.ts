/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { readFileSync } from 'node:fs';
import { In } from 'typeorm';
import ts from 'typescript';
import { UnrecoverableError } from 'bullmq';
import { OutboundStatusError } from '../../src/application/outbound-http.js';
import { MiSystemWebhook } from 'backend-upstream/entities';
import { compileInput } from '../../src/modules/access/public.js';
import type { EntityManager } from 'typeorm';
import type { JobsOptions } from 'bullmq';
import type { OutboundSend } from '../../src/application/outbound-http.js';

const source = JSON.parse(readFileSync(new URL('../fixtures/system-webhook/source.json', import.meta.url), 'utf8')) as {
	types: string;
	endpoints: Record<string, { meta: string; schema: string; handler: string }>;
	service: Record<string, string>;
	packer: Record<string, string>;
};

function compile(text: string, bindings: Record<string, unknown> = {}) {
	const compilerOptions = { target: ts.ScriptTarget.ES2022, alwaysStrict: false };
	const code = ts.transpileModule(`(${text})`, { compilerOptions }).outputText;
	return new Function(...Object.keys(bindings), `return ${code}`)(...Object.values(bindings));
}

class SourceApiError extends Error {
	constructor(readonly body: object) {
		super();
	}
}

export function createSystemWebhookSource(manager: EntityManager, id: string, updatedAt: string) {
	const repository = manager.getRepository(MiSystemWebhook);
	const events: { type: string; body: MiSystemWebhook }[] = [];
	const logs: { actorId: string; type: string; info: object }[] = [];
	let time = updatedAt;
	const FixedDate = class extends Date {
		constructor() {
			super(time);
		}
	};
	const service = {
		...Object.fromEntries(Object.entries(source.service).map(([key, value]) => [key, compile(value, { Date: FixedDate, MiSystemWebhook })])),
		systemWebhooksRepository: repository,
		idService: { gen: () => id },
		globalEventService: { publishInternalEvent(type: string, body: MiSystemWebhook) {
			events.push({ type, body });
		} },
		moderationLogService: { log(actor: { id: string }, type: string, info: object) {
			logs.push({ actorId: actor.id, type, info });
		} },
	};
	const packer = {
		...Object.fromEntries(Object.entries(source.packer).map(([key, value]) => [key, compile(value, { In })])),
		systemWebhooksRepository: repository,
	};
	const receiver = { systemWebhookService: service, systemWebhookEntityService: packer };

	return {
		events, logs,
		setUpdatedAt(value: string) {
			time = value;
		},
		async call(operation: string, input: object, actorId: string): Promise<unknown> {
			const endpoint = source.endpoints[operation];
			const validate = compileInput(compile(endpoint.schema, { systemWebhookEventTypes: compile(source.types) }));
			const callback = compile(`function () { return (${endpoint.handler}); }`, { ApiError: SourceApiError, meta: compile(endpoint.meta) }).call(receiver);
			return callback(validate(structuredClone(input)), { id: actorId });
		},
	};
}

export function createPinnedSystemWebhookCache(readActive: () => Promise<MiSystemWebhook[]>) {
	const receiver = {
		activeSystemWebhooks: [],
		activeSystemWebhooksFetched: false,
		systemWebhooksRepository: { findBy: readActive },
	};
	const fetchActive = compile(source.service.fetchActiveSystemWebhooks) as () => Promise<MiSystemWebhook[]>;
	const onMessage = compile(source.service.onMessage, { MiSystemWebhook }) as (_: string, data: string) => Promise<void>;
	return {
		readActive: fetchActive.bind(receiver),
		receive: (type: string, body: object) => onMessage.call(receiver, '', JSON.stringify({ channel: 'internal', message: { type, body } })),
	};
}

const deliverySource = JSON.parse(readFileSync(new URL('../fixtures/system-webhook/delivery-source.json', import.meta.url), 'utf8')) as {
	commit: string;
	types: string;
	endpoint: { meta: string; schema: string; handler: string };
	enqueuer: string;
	queue: string;
	processor: string;
	populateEmojis: string;
	testService: Record<string, string>;
	makeUser: string;
	dummyUsers: string[];
};

export interface SourceSystemWebhookJob {
	name: string;
	data: { type: string; content: object; webhookId: string; to: string; secret: string; createdAt: number; eventId: string };
	opts: JobsOptions;
}

export function createPinnedSystemWebhookDelivery(hooks: readonly Pick<MiSystemWebhook, 'id' | 'isActive' | 'on' | 'url' | 'secret'>[], time: number, eventId: string) {
	const DateAt = class extends Date {
		constructor() {
			super(time);
		}

		static override now() {
			return time;
		}
	};
	const jobs: SourceSystemWebhookJob[] = [];
	const queueService = {
		systemWebhookDeliverQueue: { add(name: string, data: SourceSystemWebhookJob['data'], opts: JobsOptions) {
			jobs.push({ name, data, opts });
			return Promise.resolve();
		} },
		systemWebhookDeliver: compile(deliverySource.queue, { Date: DateAt, randomUUID: () => eventId }),
	};
	const systemWebhookService = {
		fetchActiveSystemWebhooks: async () => hooks.filter(hook => hook.isActive),
		fetchSystemWebhooks: async ({ ids }: { ids: string[] }) => hooks.filter(hook => ids.includes(hook.id)),
		enqueueSystemWebhook: compile(deliverySource.enqueuer),
	};
	class NoSuchWebhookError extends Error {}
	const generateDummyUser = compile(deliverySource.makeUser, { oneDayMillis: 86400000, Date: DateAt });
	const dummies = Object.fromEntries(deliverySource.dummyUsers.map((value, index) => [`dummyUser${index + 1}`, compile(value, { generateDummyUser, oneDayMillis: 86400000, Date: DateAt })]));
	const webhookTestService = {
		...Object.fromEntries(Object.entries(deliverySource.testService).map(([name, value]) => [name, compile(value, { ...dummies, WebhookTestService: { NoSuchWebhookError } })])),
		queueService, systemWebhookService,
		customEmojiService: { populateEmojis: compile(deliverySource.populateEmojis) },
	};
	const meta = compile(deliverySource.endpoint.meta, { ms: (duration: string) => {
		if (duration !== '15min') {
			throw new Error(`Unexpected limit duration ${duration}`);
		}
		return 900000;
	} });
	const validate = compileInput(compile(deliverySource.endpoint.schema, { systemWebhookEventTypes: compile(deliverySource.types) }));
	const call = compile(`function () { return (${deliverySource.endpoint.handler}); }`, { ApiError: SourceApiError, WebhookTestService: { NoSuchWebhookError }, meta }).call({ webhookTestService });
	return {
		jobs, meta,
		sourceCommit: deliverySource.commit,
		test: async (input: object) => call(validate(structuredClone(input))),
		enqueue: async (type: string, content: object, excludes?: readonly string[]) => systemWebhookService.enqueueSystemWebhook.call({
			...systemWebhookService, queueService,
		}, type, content, { excludes }),
		process(job: SourceSystemWebhookJob['data'], ports: {
			url: string; send: OutboundSend; update(id: { id: string }, result: { latestSentAt: Date; latestStatus: number }): Promise<void>;
		}) {
			const processor = compile(deliverySource.processor, { Date: DateAt, StatusError: OutboundStatusError, Bull: { UnrecoverableError } });
			return processor.call({
				config: { url: ports.url, host: new URL(ports.url).host },
				httpRequestService: { send: ports.send },
				systemWebhooksRepository: { update: ports.update },
				logger: { debug() {}, error() {} },
			}, { data: job }) as Promise<string>;
		},
	};
}
