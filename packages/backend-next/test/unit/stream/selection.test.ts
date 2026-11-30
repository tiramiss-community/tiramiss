/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { createStreamConnection, emptyStreamFacts, type StreamNote, type StreamPorts } from '../../../src/modules/stream/public.js';

const corpus = JSON.parse(readFileSync(new URL('../../../../../docs/superpowers/compatibility/stream/selection/source-cases.json', import.meta.url), 'utf8'));

for (const record of corpus.observations) {
	test(`fixed upstream selection: ${record.id}`, async () => {
		const input = record.input;
		const original = input.facts;
		const facts = {
			...emptyStreamFacts(original.user?.id ?? null),
			following: new Map<string, { withReplies: boolean }>(Object.entries(original.following)),
			followingChannels: new Set<string>(original.followingChannels), mutedChannels: new Set<string>(original.mutingChannels),
			mutedUsers: new Set<string>(original.muting), blockingUsers: new Set<string>(original.blockingMe),
			renoteMutedUsers: new Set<string>(original.renoteMuting), mutedInstances: new Set<string>(original.mutedInstances),
			ugcVisibilityForVisitor: original.ugc,
		};
		const sent: unknown[] = [];
		let available = input.available;
		let packCalls = 0;
		const packedIds: string[] = [];
		let refresh: Promise<void> | undefined;
		const ports: StreamPorts = {
			facts: () => facts, now: () => Date.parse('2026-11-07T00:00:00.000Z'),
			hidingFollowing: async () => new Set(Object.keys(original.hidingFollowing ?? original.following)),
			send: value => sent.push(JSON.parse(JSON.stringify(value))),
			repack: async id => {
				packCalls++;
				packedIds.push(id);
				if (input.missingNote) {
					throw new Error('MISSING_NOTE');
				}
				return structuredClone(input.packed ?? input.payload);
			},
			reaction: async () => ':own:',
			selection: {
				ownsList: async () => input.owns,
				listMemberships: async () => new Map(input.members.map((id: string) => [id, { withReplies: undefined }])),
				roleAvailable: async () => available,
				ownsAntenna: async () => input.owns,
			},
			repeat: callback => {
				refresh = callback();
				return () => {};
			},
		};
		const stream = createStreamConnection(ports);
		await stream.receive({ type: 'connect', body: { id: 'channel-id', channel: record.channel, params: input.params, pong: true } });
		await refresh;
		expect(sent).toEqual(record.accepted ? [{ type: 'connected', body: { id: 'channel-id' } }] : []);
		sent.length = 0;
		available = input.availableOnEvent;
		const publication = {
			channel: record.channel === 'userList' ? 'notesStream' : `${record.channel === 'antenna' ? 'antennaStream' : 'roleTimelineStream'}:target`,
			message: record.channel === 'userList' ? input.payload : { type: input.eventType ?? 'note', body: input.payload },
		};
		if (record.error) {
			await expect(stream.publish(publication)).rejects.toThrow('STREAM_CHANNEL_DELIVERY_FAILED');
		} else {
			await stream.publish(publication);
		}
		expect(sent).toEqual(record.sent);
		expect(packCalls).toBe(record.packCalls);
		expect(packedIds).toEqual(record.packArguments.map((call: { id: string }) => call.id));
		for (const call of record.packArguments) {
			expect(call.viewerId).toBe(facts.userId);
			expect(call.detail).toBe(true);
		}
		stream.dispose();
	});
}

test('list membership refresh uses five seconds and disconnect, replacement and disposal cancel it', async () => {
	expect(corpus.lifecycle.listenersBefore).toEqual([1, 1]);
	expect(corpus.lifecycle.listenersAfter).toEqual([0, 0]);
	const sent: any[] = [];
	let members = new Map<string, { withReplies: undefined }>([['author', { withReplies: undefined }]]);
	const scheduled = new Set<() => Promise<void>>();
	let refresh: Promise<void> | undefined;
	const stream = createStreamConnection({
		facts: () => emptyStreamFacts('viewer'), now: () => 0, send: value => sent.push(value), repack: async () => null, reaction: async () => undefined,
		selection: { ownsList: async () => true, listMemberships: async () => members, roleAvailable: async () => true, ownsAntenna: async () => true },
		repeat: (callback, milliseconds) => {
			expect([milliseconds]).toEqual(corpus.lifecycle.intervalMs);
			scheduled.add(callback);
			refresh = callback();
			return () => {
				scheduled.delete(callback);
			};
		},
	});
	const connect = () => stream.receive({ type: 'connect', body: { id: 'list', channel: 'userList', params: { listId: 'target' } } });
	const note = { id: 'n', userId: 'author', user: { id: 'author' }, visibility: 'public', text: 'hello', createdAt: '2026-11-07T00:00:00Z' } as StreamNote;
	await connect();
	await refresh;
	await stream.publish({ channel: 'notesStream', message: note });
	expect(sent).toHaveLength(1);
	members = new Map();
	await Promise.all([...scheduled].map(callback => callback()));
	await stream.publish({ channel: 'notesStream', message: note });
	expect(sent).toHaveLength(1);
	await connect();
	await refresh;
	expect(scheduled.size).toBe(1);
	await stream.receive({ type: 'disconnect', body: { id: 'list' } });
	expect(scheduled.size).toBe(0);
	await connect();
	await refresh;
	stream.dispose();
	expect(scheduled.size).toBe(corpus.lifecycle.timersAfter);
});

test('overlapping list reads retain the fixed-source completion order', async () => {
	const pending: ((value: ReadonlyMap<string, { withReplies: undefined }>) => void)[] = [];
	let refresh!: () => Promise<void>;
	const sent: any[] = [];
	const stream = createStreamConnection({
		facts: () => emptyStreamFacts('viewer'), now: () => 0, send: value => sent.push(value), repack: async () => null, reaction: async () => undefined,
		selection: {
			ownsList: async () => true,
			listMemberships: () => new Promise(resolve => pending.push(resolve)),
			roleAvailable: async () => true,
			ownsAntenna: async () => true,
		},
		repeat: callback => {
			refresh = callback;
			return () => {};
		},
	});
	await stream.receive({ type: 'connect', body: { id: 'list', channel: 'userList', params: { listId: 'target' } } });
	const earlier = refresh();
	const later = refresh();
	const note = { id: 'n', userId: 'author', user: { id: 'author' }, visibility: 'public', text: 'hello', createdAt: '2026-11-07T00:00:00Z' } as StreamNote;
	pending[1](new Map());
	await later;
	await stream.publish({ channel: 'notesStream', message: note });
	expect(sent.map(value => value.body.body.userId)).toEqual(corpus.lifecycle.completionOrderSnapshots[0]);
	pending[0](new Map([['author', { withReplies: undefined }]]));
	await earlier;
	await stream.publish({ channel: 'notesStream', message: note });
	expect(sent.map(value => value.body.body.userId)).toEqual(corpus.lifecycle.completionOrderSnapshots[1]);
	stream.dispose();
});
