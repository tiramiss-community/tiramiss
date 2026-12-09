/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { createChannelManagement } from '../../../src/modules/channel/public.js';
import { InputInvalid, createAccessRequest } from '../../../src/modules/access/public.js';
import corpus from '../../../../../docs/superpowers/compatibility/channel-management/corpus.json' with { type: 'json' };
import observations from '../../../../../docs/superpowers/compatibility/channel-management/observations.json' with { type: 'json' };
import type { ChannelOperation, ChannelRow } from '../../../src/modules/channel/public.js';
for (const sample of corpus.cases) {
	const item = sample as typeof sample & { actorId?: string | null; moderator?: boolean; favorited?: boolean; fail?: string };
	test(`channel management matches pinned source: ${item.id}`, async () => {
		let rows: ChannelRow[] = [{ ...structuredClone(corpus.row), lastNotedAt: new Date(corpus.row.lastNotedAt) }];
		let favorites = item.favorited ? [{ userId: 'alice', channelId: 'channel' }] : [];
		const fail = (operation: string) => {
			if (item.fail === operation) {
				throw Error(`${operation} unavailable`); 
			} 
		};
		const application = createChannelManagement({
			readActor: async () => ({ isSuspended: false, isModerator: !!item.moderator, isAdministrator: false, movedToUri: null, rateLimitFactor: 1, canCreateChannel: true }),
			limit: async () => {}, find: async id => rows.find(row => row.id === id) ?? null,
			ownsFile: async (id, userId) => (id === 'banner' && userId === 'alice') || (id === 'otherbanner' && userId === 'bob'),
			async insert(row) {
				fail('insert'); const saved = { lastNotedAt: null, pinnedNoteIds: [], color: '#86b300', isArchived: false, usersCount: 0, notesCount: 0, ...row };
				rows.push(saved); return saved;
			},
			async update(id, change) {
				fail('update'); rows = rows.map(row => row.id === id ? { ...row, ...change } : row); 
			},
			async favorite(_id, userId, channelId) {
				if (favorites.some(row => row.userId === userId && row.channelId === channelId)) {
					throw Error('duplicate'); 
				} favorites.push({ userId, channelId }); 
			},
			async unfavorite(userId, channelId) {
				favorites = favorites.filter(row => row.userId !== userId || row.channelId !== channelId); 
			},
			async load(row, viewerId, detailed) {
				return { bannerUrl: row.bannerId === 'banner' ? 'https://files.test/banner' : row.bannerId === 'otherbanner' ? 'https://files.test/other' : null,
													...(viewerId ? { viewer: { isFollowing: false, isFavorited: favorites.some(f => f.userId === viewerId && f.channelId === row.id), isMuting: false } } : {}),
													...(detailed ? { pinnedNotes: [{ id: 'note2' }, { id: 'note1' }] } : {}) };
			},
			newId: () => corpus.newId, createdAtFromId: () => corpus.now,
		});
		const operation = item.operation as ChannelOperation;
		const actorId = 'actorId' in item ? item.actorId : corpus.actorId;
		const access = createAccessRequest({ requireCredential: operation !== 'show', ...(operation === 'show' ? {} : { kind: 'write:channels' }) }, actorId ? { userId: actorId, native: true } : null);
		let result: unknown, error: unknown;
		try {
			result = await application.execute(operation, access, structuredClone(item.input), corpus.now); 
		} catch (caught) {
			const e = caught as Error & { code?: string; id?: string };
			error = e.code ? { code: e.code, ...(e.id ? { id: e.id } : {}) } : caught instanceof InputInvalid ? { code: 'INVALID_PARAM' } : { message: e.message };
		}
		expect(JSON.parse(JSON.stringify({ id: item.id, result, error, rows, favorites }))).toEqual(observations.cases.find(row => row.id === item.id));
	});
}
