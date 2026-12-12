/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import ts from 'typescript';

const commit = '8e07cf085adf7009583d234a208e30436f020e26';

function source(path) {
	const fullPath = `packages/backend/src/${path}.ts`;
	const text = execFileSync('git', ['show', `${commit}:${fullPath}`], { encoding: 'utf8' });
	return ts.createSourceFile(fullPath, text, ts.ScriptTarget.Latest, true);
}

function find(node, matches) {
	const found = matches(node) ? node : ts.forEachChild(node, child => find(child, matches));
	if (found) {
		return found;
	}
}

function initializer(file, name) {
	const declaration = find(file, node => ts.isVariableDeclaration(node) && node.name.getText() === name);
	return declaration.initializer.getText();
}

function methods(path, names) {
	const file = source(path);
	return Object.fromEntries(names.map(name => {
		const method = find(file, node => ts.isMethodDeclaration(node) && node.name.getText() === name);
		const params = method.parameters.map(parameter => parameter.getText()).join(', ');
		return [name, `async function (${params}) ${method.body.getText()}`];
	}));
}

function endpoint(name) {
	const file = source(`server/api/endpoints/admin/system-webhook/${name}`);
	const call = find(file, node => ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword);
	return { meta: initializer(file, 'meta'), schema: initializer(file, 'paramDef'), handler: call.arguments[2].getText() };
}

const endpoints = Object.fromEntries(['create', 'delete', 'list', 'show', 'update'].map(name => [name, endpoint(name)]));

const fixture = {
	commit, endpoints, types: initializer(source('models/SystemWebhook'), 'systemWebhookEventTypes'),
	service: methods('core/SystemWebhookService', ['createSystemWebhook', 'updateSystemWebhook', 'deleteSystemWebhook', 'fetchSystemWebhooks', 'fetchActiveSystemWebhooks', 'onMessage']),
	packer: methods('core/entities/SystemWebhookEntityService', ['pack', 'packMany']),
};

writeFileSync(new URL('source.json', import.meta.url), JSON.stringify(fixture, null, '\t') + '\n');

const testService = source('core/WebhookTestService');
const makeUser = find(testService, node => ts.isFunctionDeclaration(node) && node.name?.getText() === 'generateDummyUser').getText();
const delivery = {
	commit, endpoint: endpoint('test'), types: fixture.types,
	enqueuer: methods('core/SystemWebhookService', ['enqueueSystemWebhook']).enqueueSystemWebhook,
	queue: methods('core/QueueService', ['systemWebhookDeliver']).systemWebhookDeliver,
	processor: methods('queue/processors/SystemWebhookDeliverProcessorService', ['process']).process,
	testService: methods('core/WebhookTestService', ['testSystemWebhook', 'generateAbuseReport', 'toPackedUserLite']),
	makeUser, dummyUsers: ['dummyUser1', 'dummyUser2', 'dummyUser3'].map(name => initializer(testService, name)),
	populateEmojis: methods('core/CustomEmojiService', ['populateEmojis']).populateEmojis,
};

writeFileSync(new URL('delivery-source.json', import.meta.url), JSON.stringify(delivery, null, '\t') + '\n');
