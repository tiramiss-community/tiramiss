/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { createStreamConnection, emptyStreamFacts } from '../../../src/modules/stream/public.js';
const corpus = JSON.parse(readFileSync(new URL('../../../../../docs/superpowers/compatibility/stream/collections/source-cases.json', import.meta.url), 'utf8'));
for (const record of corpus.observations) {
	test(`fixed upstream channel: ${record.id}`, async () => {
		const { facts: original, params, payload } = record.input;
		const snapshot = structuredClone(payload);
		const facts = {
			...emptyStreamFacts(original.user?.id ?? null),
			following: new Map<string, {
				withReplies: boolean;
			}>(Object.entries(original.following)),
			followingChannels: new Set<string>(original.followingChannels),
			mutedChannels: new Set<string>(original.mutingChannels),
			mutedUsers: new Set<string>(original.muting),
			blockingUsers: new Set<string>(original.blockingMe),
			renoteMutedUsers: new Set<string>(original.renoteMuting),
			mutedInstances: new Set<string>(original.mutedInstances),
			ugcVisibilityForVisitor: original.ugc,
		};
		const sent: unknown[] = [];
		const stream = createStreamConnection({
			facts: () => facts,
			now: () => Date.parse('2026-11-07T00:00:00.000Z'),
			hidingFollowing: async () => new Set(Object.keys(original.hidingFollowing ?? original.following)),
			send: (value) => sent.push(JSON.parse(JSON.stringify(value))),
			repack: async () => {
				throw new Error('Channel must preserve published snapshots');
			},
			reaction: async () => ':own:',
		});
		await stream.receive({ type: 'connect', body: { id: 'channel-id', channel: 'channel', params, pong: true } });
		expect(sent).toEqual(record.accepted ? [{ type: 'connected', body: { id: 'channel-id' } }] : []);
		sent.length = 0;
		await stream.publish({ channel: 'notesStream', message: payload });
		expect(sent).toEqual(record.sent);
		expect(payload).toEqual(snapshot);
	});
}

for (const record of corpus.clips) {
	test(`fixed upstream clip: ${record.id}`, async () => {
		const sent: unknown[] = [];
		let row = record.row;
		const stream = createStreamConnection({
			facts: () => emptyStreamFacts(record.userId),
			now: () => 0,
			send: value => sent.push(value),
			repack: async () => null,
			reaction: async () => undefined,
			clip: async (id: string) => id === 'clip' ? row : null,
		});
		await stream.receive({ type: 'connect', body: { id: 'channel-id', channel: 'clip', params: record.params, pong: true } });
		expect(sent).toEqual(record.accepted ? [{ type: 'connected', body: { id: 'channel-id' } }] : []);
		row = record.afterInit ? { ...row, ...record.afterInit } : row;
		sent.length = 0;
		for (const type of ['updated', 'other', 'deleted']) {
			await stream.publish({ channel: 'clipStream:clip', message: { type, body: { ignored: true } } });
		}
		expect(sent).toEqual(record.sent);
		await stream.receive({ type: 'disconnect', body: { id: 'channel-id' } });
		await stream.publish({ channel: 'clipStream:clip', message: { type: 'updated' } });
		expect(sent).toEqual(record.sent);
	});
}

test('disconnect suppresses a pending clip initialization', async () => {
	const sent: unknown[] = [];
	let finish!: (value: { userId: string; isPublic: boolean }) => void;
	const stream = createStreamConnection({
		facts: () => emptyStreamFacts(null), now: () => 0, send: value => sent.push(value),
		repack: async () => null, reaction: async () => undefined,
		clip: () => new Promise(resolve => {
			finish = resolve;
		}),
	});
	const pending = stream.receive({ type: 'connect', body: { id: 'x', channel: 'clip', params: { clipId: 'clip' }, pong: true } });
	await stream.receive({ type: 'disconnect', body: { id: 'x' } });
	finish({ userId: 'owner', isPublic: true });
	await pending;
	await stream.publish({ channel: 'clipStream:clip', message: { type: 'updated' } });
	expect(sent).toEqual([]);
	stream.dispose();
});

test('a processed channel disconnect suppresses an already-started reaction lookup', async () => {
	expect(corpus.lifecycle.pendingReactionAfterDispose).toHaveLength(1);
	const sent: unknown[] = [];
	let started!: () => void;
	let finish!: (reaction: string) => void;
	const waiting = new Promise<void>(resolve => {
		started = resolve;
	});
	const stream = createStreamConnection({
		facts: () => emptyStreamFacts('viewer'), now: () => 0, send: value => sent.push(value), repack: async () => null,
		reaction: () => {
			started();
			return new Promise(resolve => {
				finish = resolve;
			});
		},
	});
	await stream.receive({ type: 'connect', body: { id: 'x', channel: 'channel', params: { channelId: 'channel' } } });
	const payload = corpus.lifecycle.pendingReactionAfterDispose[0].body.body;
	const publishing = stream.publish({ channel: 'notesStream', message: payload });
	await waiting;
	await stream.receive({ type: 'disconnect', body: { id: 'x' } });
	finish(':own:');
	await publishing;
	await stream.publish({ channel: 'notesStream', message: payload });
	expect(sent).toEqual([]);
	stream.dispose();
});
