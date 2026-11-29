/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { createStreamConnection, emptyStreamFacts } from '../../../src/modules/stream/public.js';
import type { StreamChannelDefinition } from '../../../src/modules/stream/channel.js';

const oracle = JSON.parse(readFileSync(new URL('../../../../../docs/superpowers/compatibility/stream/command-cases.json', import.meta.url), 'utf8'));

for (const record of oracle.observations) {
	test(`fixed upstream command wire: ${record.id}`, async () => {
		const sent: unknown[] = [];
		const definitions = new Map<string, StreamChannelDefinition>();
		for (const name of ['main', 'homeTimeline', 'queueStats']) {
			definitions.set(name, {
				requireCredential: name !== 'queueStats', kind: name === 'queueStats' ? null : 'read:account', shouldShare: name !== 'homeTimeline',
				create: ({ params, send }) => params.deny ? null : { onMessage: send },
			});
		}
		const stream = createStreamConnection({
			facts: () => ({ ...emptyStreamFacts(record.input.user?.id ?? null), ugcVisibilityForVisitor: record.input.ugc }),
			now: () => 0, send: value => sent.push(JSON.parse(JSON.stringify(value))),
			repack: async () => null, reaction: async () => undefined, tokenPermissions: record.input.token?.permission,
		}, definitions);
		try {
			for (const operation of record.input.operations) {
				if ('frame' in operation) {
					await stream.receive(operation.frame);
				}
				if ('subscribeRange' in operation) {
					for (let i = 0; i < operation.subscribeRange; i++) {
						await stream.receive({ type: 's', body: { id: String(i) } });
					}
				}
				if (operation.publish) {
					await stream.publish(operation.publish);
				}
				if (operation.close) {
					stream.dispose();
				}
			}
			expect(sent).toEqual(record.sent);
		} finally {
			stream.dispose();
		}
	});
}

test.each(['me', null])('broadcast reaches %s without a channel or note subscription', async userId => {
	const sent: unknown[] = [];
	const f = emptyStreamFacts(userId);
	const stream = createStreamConnection({ facts: () => f, now: () => 0, send: value => sent.push(value), repack: async () => null, reaction: async () => undefined });
	f.ugcVisibilityForVisitor = 'none';
	await stream.publish({ channel: 'broadcast', message: { type: 'emojiAdded', body: { emoji: { name: 'wave' } } } });
	await stream.publish({ channel: 'broadcast', message: { type: 'announcementCreated', body: null } });
	expect(sent).toEqual([
		{ type: 'emojiAdded', body: { emoji: { name: 'wave' } } },
		{ type: 'announcementCreated', body: null },
	]);
	stream.dispose();
	await stream.publish({ channel: 'broadcast', message: { type: 'emojiAdded', body: {} } });
	expect(sent).toHaveLength(2);
});
