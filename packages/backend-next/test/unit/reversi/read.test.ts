/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { createReversiReader, renderReversi, ReversiGameMissing } from '../../../src/modules/reversi/read.js';
import { createAccessRequest } from '../../../src/modules/access/public.js';
import type { ReversiRow, ReversiReadPorts } from '../../../src/modules/reversi/read.js';
const directory = new URL('../../../../../docs/superpowers/compatibility/reversi-read/', import.meta.url);
const corpus = JSON.parse(readFileSync(new URL('corpus.json', directory), 'utf8')) as { rows: ReversiRow[]; users: { id: string; username: string; name: string }[] };
const source = JSON.parse(readFileSync(new URL('observations.json', directory), 'utf8')) as { cases: { id: string; result: unknown }[] };
const createdAtFromId = (id: string) => parseInt(id.slice(0, 8), 36) + 946684800000;
for (const [index, original] of corpus.rows.entries()) {
	test(`pure detailed pack matches fixed source row ${index + 1}`, () => {
		const game = { ...original, startedAt: original.startedAt && new Date(original.startedAt), endedAt: original.endedAt && new Date(original.endedAt) };
		const user = (id: string) => {
			const row = corpus.users.find(user => user.id === id)!;
			return { id, username: row.username, name: row.name };
		};
		expect(renderReversi({ game, user1: user(game.user1Id), user2: user(game.user2Id) }, createdAtFromId, true)).toEqual(source.cases.find(row => row.id === `show-row-${index + 1}`)!.result);
	});
}

function ports(): ReversiReadPorts {
	return { get: vi.fn().mockResolvedValue(corpus.rows[0]), load: vi.fn().mockRejectedValue(Error('should not load')), list: vi.fn().mockResolvedValue([]), idFromDate: String, createdAtFromId };
}

test('matching CRC skips all participant and Meta material access', async () => {
	const store = ports();
	expect(await createReversiReader(store).verify({ gameId: corpus.rows[0].id, crc32: '1234' }, 0)).toEqual({ desynced: false });
	expect(store.load).not.toHaveBeenCalled();
});
test('missing show is declared API error while missing CRC is the pinned generic failure', async () => {
	const store = ports(); vi.mocked(store.get).mockResolvedValue(null);
	const reader = createReversiReader(store);
	await expect(reader.show({ gameId: 'missing' }, 0)).rejects.toBeInstanceOf(ReversiGameMissing);
	await expect(reader.verify({ gameId: 'missing', crc32: '' }, 0)).rejects.toThrow('game not found');
});
test('anonymous my list retains public filter and pagination with both bounds stays descending', async () => {
	const store = ports(); vi.mocked(store.load).mockResolvedValue([]);
	await createReversiReader(store).list(createAccessRequest({}, null), { my: true, sinceId: 'aaa', untilId: 'zzz', limit: 2, sinceDate: 10 }, 42);
	expect(store.list).toHaveBeenCalledWith({ sinceId: 'aaa', untilId: 'zzz', order: 'DESC' }, 2, null, 42);
});
