/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { readFileSync } from 'node:fs';
import { In } from 'typeorm';
import ts from 'typescript';
import { MiSystemWebhook } from 'backend-upstream/entities';
import { compileInput } from '../../src/modules/access/public.js';
import type { EntityManager } from 'typeorm';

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
