/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { createHostRules } from '../../../src/modules/federation/public.js';
import { createCreateNote } from '../../../src/modules/note/create-note.js';
import { concatNoteContentsForKeywordCheck, matchesWords } from '../../../src/modules/note/keywords.js';
import type { RemoteUserPorts, Account, RemoteActorCreateScope } from '../../../src/modules/federation/public.js';
import type { MentionedRemoteUser, NewNote, NewPoll, NoteAttachableFile, NoteCreateAuthor, NotePostSaveInput, NoteWrites, RelatedChannel, RelatedNote } from '../../../src/modules/note/create-contract.js';

const author: NoteCreateAuthor = { id: 'author', username: 'author', host: null, isSuspended: false, movedToUri: null, isBot: false, canPublicNote: true, mentionLimit: 20, rateLimitFactor: 1, sensitiveWords: [], prohibitedWords: [] };
const actor = { userId: 'author', canWriteNote: true };
const ownedFiles: NoteAttachableFile[] = [{ id: 'img', type: 'image/png' }, { id: 'vid', type: 'video/mp4' }];
const now = 1_000_000;
const unavailable = async (): Promise<never> => {
	throw new Error('remote unavailable');
};
const actorScope: RemoteActorCreateScope = { insertUser: unavailable, insertProfile: unavailable, insertPublickey: unavailable };
const remotePorts: RemoteUserPorts = {
	clearActorImages: async () => {},
	reportActorImageFailure: () => {},
	updateUsersChart: () => {}, startActorInstanceRegistration: () => {},
	startUserHashtags: () => {},
	selfHost: 'example.com', localId: () => null, readByAccount: async () => null, readByUri: async () => null, readLocal: async () => null,
	markAttempt: unavailable, repairUri: unavailable, webfinger: unavailable, acquireActor: unavailable, insertActor: unavailable, refreshActor: unavailable,
	actorTransactions: { run: work => work(actorScope) },
};
const noRelations = {
	readNote: async () => null, isBlocking: async () => false, isFollowing: async () => false,
	readChannel: async () => null, readMentionedRemoteUsers: async () => [],
	readUserIds: async () => [], remoteUsers: remotePorts,
};

interface World {
	notes?: RelatedNote[];
	// [blocker, blockee]
	blockings?: [string, string][];
	// [follower, followee]
	followings?: [string, string][];
	channels?: (RelatedChannel & { isArchived?: boolean; })[];
	remoteUsers?: (MentionedRemoteUser & { id: string; })[];
	// この並びを DB の返却順とみなす。
	users?: { id: string; username: string; host: string | null; }[];
}

function related(id: string, facts: Partial<RelatedNote> = {}): RelatedNote {
	return {
		id, userId: 'other', userHost: null, text: id, cw: null, fileIds: [], hasPoll: false, replyId: null, renoteId: null, threadId: null,
		channelId: null, visibility: 'public', visibleUserIds: [], mentions: [], replyUserId: null, localOnly: false, ...facts,
	};
}

function setup(facts: NoteCreateAuthor | null = author, options: { files?: NoteAttachableFile[]; failPoll?: boolean; failRender?: boolean; renderWait?: () => Promise<void>; world?: World; checkedAt?: number; ports?: Partial<RemoteUserPorts>; } = {}) {
	const world = options.world ?? {};
	const events: string[] = [];
	const notes: NewNote[] = [];
	const polls: NewPoll[] = [];
	const after: NotePostSaveInput[] = [];
	const fileReads: [string, string[]][] = [];
	const accountReads: { usernameLower: string; host: string | null; }[][] = [];
	const files = options.files ?? ownedFiles;
	const writes = (scope: string): NoteWrites => ({
		insertNote: async note => {
			events.push(`${scope}:note`);
			notes.push(note);
		},
		insertPoll: async poll => {
			events.push(`${scope}:poll`);
			if (options.failPoll) {
				throw new Error('poll insert failed');
			}
			polls.push(poll);
		},
	});
	const create = createCreateNote({
		readAuthor: async () => facts,
		limit: async () => { },
		readOwnedFiles: async (userId, ids) => {
			events.push('files');
			fileReads.push([userId, ids]);
			return ids.flatMap(id => files.filter(file => file.id === id));
		},
		readNote: async id => {
			events.push(`note:${id}`);
			return world.notes?.find(note => note.id === id) ?? null;
		},
		isBlocking: async (blocker, blockee) => {
			events.push(`blocking:${blocker}:${blockee}`);
			return world.blockings?.some(([a, b]) => a === blocker && b === blockee) ?? false;
		},
		isFollowing: async (follower, followee) => {
			events.push(`following:${follower}:${followee}`);
			return world.followings?.some(([a, b]) => a === follower && b === followee) ?? false;
		},
		readChannel: async (id, { includeArchived }) => {
			events.push(`channel:${id}:${includeArchived ? 'any' : 'active'}`);
			const channel = world.channels?.find(c => c.id === id && (includeArchived || !c.isArchived));
			return channel ? { ...channel } : null;
		},
		readMentionedRemoteUsers: async ids => ids.flatMap(id => (world.remoteUsers ?? []).filter(user => user.id === id).map(({ id: _, ...user }) => user)),
		readUserIds: async ids => {
			events.push('users');
			return (world.users ?? []).filter(user => ids.includes(user.id)).map(user => user.id);
		},
		remoteUsers: {
			...remotePorts, readByAccount: async account => {
				accountReads.push([{ usernameLower: account.username, host: account.host }]);
				const user = world.users?.find(user => user.username.toLowerCase() === account.username && user.host === account.host);
				return user ? { ...user, uri: null, lastFetchedAtMs: now, isDeleted: false, tags: [] } : null;
			}, ...options.ports,
		},
		writes: writes('root'),
		transactions: {
			run: async work => {
				events.push('begin');
				const result = await work(writes('tx'));
				events.push('commit');
				return result;
			},
		},
		afterSaved: input => {
			events.push('after');
			after.push(input);
		},
		newId: () => 'new',
		currentTime: () => options.checkedAt ?? now,
		matchesWords,
	});
	const render = async (id: string, viewerId: string) => {
		events.push(`render:${id}:${viewerId}`);
		await options.renderWait?.();
		if (options.failRender) {
			throw new Error('render failed');
		}
		return { id };
	};
	return { createNote: (input: unknown, credential: typeof actor | null = actor) => create.createNote(credential, input, now, render), events, notes, polls, after, fileReads, accountReads };
}

test('text is trimmed and plain persisted fields do not depend on HTTP or ORM', async () => {
	const { createNote, notes, polls, after, events } = setup();
	expect(await createNote({ text: '  hello  ' })).toEqual({ id: 'new' });
	expect(notes).toEqual([{
		id: 'new', userId: 'author', userHost: null, text: 'hello', cw: null, visibility: 'public', localOnly: false, reactionAcceptance: null, channelId: null,
		fileIds: [], attachedFileTypes: [], hasPoll: false, replyId: null, renoteId: null, threadId: null, replyUserId: null, replyUserHost: null,
		renoteUserId: null, renoteUserHost: null, renoteChannelId: null, visibleUserIds: [], mentions: [], mentionedRemoteUsers: [], tags: [], emojis: [],
	}]);
	expect(polls).toEqual([]);
	expect(after).toEqual([expect.objectContaining({ noteId: 'new', userId: 'author', repliedNoteId: null, renotedNoteId: null, channelId: null, pollExpiresAtMs: null })]);
	expect(after[0].createdSnapshot?.note).toEqual(notes[0]);
	// 本家 NoteCreateService.ts:704-726: 投票なしは transaction を使わない単独 insert。
	expect(events).toEqual(['root:note', 'render:new:author', 'after']);
});

test.each([
	[{ sensitiveWords: ['needle'] }, { text: 'needle' }, 'home'],
	[{ sensitiveWords: ['needle'] }, { text: 'needle', cw: 'safe' }, 'public'],
	[{ sensitiveWords: ['needle'] }, { text: 'safe', cw: 'needle' }, 'home'],
	[{ canPublicNote: false }, { text: 'hello' }, 'home'],
	[{ canPublicNote: false }, { text: 'hello', visibility: 'followers' }, 'followers'],
] as const)('public visibility correction with %j and %j', async (facts, input, visibility) => {
	const { createNote, notes } = setup({ ...author, ...facts, sensitiveWords: [...('sensitiveWords' in facts ? facts.sensitiveWords : [])] });
	await createNote(input);
	expect(notes[0].visibility).toBe(visibility);
});

test.each(['ab', 'a b', '/^ab/m'])('prohibited words %s examine CW concatenated with text', async word => {
	const { createNote, notes } = setup({ ...author, prohibitedWords: [word] });
	await expect(createNote({ text: 'b', cw: 'a' })).rejects.toMatchObject({ code: 'CONTAINS_PROHIBITED_WORDS' });
	expect(notes).toEqual([]);
});

test('keyword matching uses AND terms, RE2 flags, and ignores invalid expressions', () => {
	expect(matchesWords('Foo BAR', ['Foo BAR'])).toBe(true);
	expect(matchesWords('Foo', ['Foo BAR'])).toBe(false);
	expect(matchesWords('Foo', ['/foo/i'])).toBe(true);
	expect(matchesWords('Foo', ['/[bad/'])).toBe(false);
	expect(matchesWords('Foo', ['/(?=Foo)/'])).toBe(false);
});

// 本家 UtilityService.ts:70-81 の連結形。
test('prohibited word contents join cw and text directly, then poll choices on separate lines', () => {
	expect(concatNoteContentsForKeywordCheck({ cw: 'a', text: 'b', pollChoices: [] })).toBe('ab\n\n');
	expect(concatNoteContentsForKeywordCheck({ cw: null, text: null, pollChoices: ['x', 'y'] })).toBe('\nx\ny\n');
});

// 本家 NoteCreateService.ts:472-489: sensitiveWords は cw ?? text だけ、禁止語は選択肢と trim 前の text も見る。
test('prohibited words reach poll choices and untrimmed text while sensitive words ignore choices', async () => {
	const prohibited = setup({ ...author, prohibitedWords: ['forbidden'] });
	await expect(prohibited.createNote({ text: 'ok', poll: { choices: ['fine', 'forbidden'] } })).rejects.toMatchObject({ code: 'CONTAINS_PROHIBITED_WORDS' });
	const spaced = setup({ ...author, prohibitedWords: ['/^\\s+lead/'] });
	await expect(spaced.createNote({ text: '  lead' })).rejects.toMatchObject({ code: 'CONTAINS_PROHIBITED_WORDS' });
	const sensitive = setup({ ...author, sensitiveWords: ['needle'] });
	await sensitive.createNote({ text: 'safe', poll: { choices: ['needle', 'b'] } });
	expect(sensitive.notes[0].visibility).toBe('public');
	expect([prohibited.notes, spaced.notes, prohibited.polls]).toEqual([[], [], []]);
});

test('rate executes before suspended, moved, scope and schema; factor<=0 skips rate', async () => {
	const events: string[] = [];
	const writes: NoteWrites = {
		insertNote: async () => {
			events.push('insert');
		}, insertPoll: async () => { },
	};
	const dependencies = {
		...noRelations, readOwnedFiles: async () => [], writes, transactions: { run: async <T>(work: (scope: NoteWrites) => Promise<T>) => work(writes) },
		afterSaved: () => { }, newId: () => 'new', currentTime: () => 123, matchesWords,
	};
	const create = createCreateNote({
		...dependencies,
		readAuthor: async () => ({ ...author, isSuspended: true }),
		limit: async (_id, factor) => {
			events.push(`rate:${factor}`);
			throw new Error('rate failure');
		},
	});
	await expect(create.createNote({ ...actor, canWriteNote: false }, {}, 123, async id => id)).rejects.toThrow('rate failure');
	expect(events).toEqual(['rate:1']);
	const noLimit = createCreateNote({
		...dependencies, readAuthor: async () => ({ ...author, rateLimitFactor: 0 }), limit: async () => {
			throw new Error('must skip');
		},
	});
	expect(await noLimit.createNote(actor, { text: 'hello' }, 123, async id => id)).toBe('new');
});

test.each([
	[null, actor, 'AUTHENTICATION_FAILED'],
	[author, null, 'CREDENTIAL_REQUIRED'],
	[{ ...author, isSuspended: true }, actor, 'YOUR_ACCOUNT_SUSPENDED'],
	[{ ...author, movedToUri: 'https://moved.test/' }, actor, 'YOUR_ACCOUNT_MOVED'],
	[author, { ...actor, canWriteNote: false }, 'PERMISSION_DENIED'],
] as const)('credentials and actor facts reject before invalid input (%s)', async (facts, credential, code) => {
	const { createNote, notes } = setup(facts);
	await expect(createNote({}, credential)).rejects.toMatchObject({ code });
	expect(notes).toEqual([]);
});

test('an insert failure is not retried and never renders or starts post-save work', async () => {
	let inserts = 0;
	const events: string[] = [];
	const writes: NoteWrites = {
		insertNote: async () => {
			inserts++; throw new Error('DB outcome unknown');
		}, insertPoll: async () => { },
	};
	const create = createCreateNote({
		...noRelations, readAuthor: async () => author, readOwnedFiles: async () => [], writes, transactions: { run: work => work(writes) }, afterSaved: () => {
			events.push('after');
		}, newId: () => 'new', currentTime: () => 123, limit: async () => { }, matchesWords,
	});
	await expect(create.createNote(actor, { text: 'hello' }, 123, async id => {
		events.push('render');
		return id;
	})).rejects.toThrow('DB outcome unknown');
	expect(inserts).toBe(1);
	expect(events).toEqual([]);
});

test.each([false, true].flatMap(poll => [false, true].map(reject => ({ poll, reject }))))('post-save work waits for render settlement poll=$poll reject=$reject', async ({ poll, reject }) => {
	const rendering = deferred<void>();
	const entered = deferred<void>();
	const { createNote, after } = setup(author, { renderWait: () => {
		entered.resolve(); return rendering.promise;
	} });
	const failure = new Error('render failed');
	const pending = createNote({ text: 'hello', ...(poll ? { poll: { choices: ['a', 'b'] } } : {}) });
	const settled = reject ? expect(pending).rejects.toBe(failure) : expect(pending).resolves.toEqual({ id: 'new' });
	try {
		await entered.promise;
		expect(after).toEqual([]);
	} finally {
		if (reject) {
			rendering.reject(failure);
		} else {
			rendering.resolve();
		}
		await settled;
	}
	expect(after).toHaveLength(1);
	expect(after[0]).toMatchObject({ noteId: 'new', createdSnapshot: { note: { hasPoll: poll } } });
});

// 本家 NoteCreateService.ts:573-591: trim 前の text では行頭にならないコードブロックが、trim 後はコードブロックになる。
test('MFM extraction parses trimmed text so a fenced mention stays literal', async () => {
	const { createNote, notes } = setup(author, { world: { users: [{ id: 'foo', username: 'foo', host: null }] } });
	await expect(createNote({ text: '  ```\n@foo\n``` ' })).resolves.toEqual({ id: 'new' });
	expect(notes[0]).toMatchObject({ text: '```\n@foo\n```', mentions: [] });
});

// 本家 notes/create.ts:226 と NoteCreateService.ts:304-317,648,673。
test('attachments keep requested order and MIME types, and fileIds hide mediaIds entirely', async () => {
	const { createNote, notes, fileReads } = setup();
	await createNote({ fileIds: ['vid', 'img'], mediaIds: ['missing'] });
	expect(fileReads).toEqual([['author', ['vid', 'img']]]);
	expect(notes[0]).toMatchObject({ text: null, fileIds: ['vid', 'img'], attachedFileTypes: ['video/mp4', 'image/png'] });
	const alias = setup();
	await alias.createNote({ mediaIds: ['img'] });
	expect(alias.notes[0]).toMatchObject({ fileIds: ['img'], attachedFileTypes: ['image/png'] });
});

// 本家 NoteCreateService.ts:573-582: 添付・投票があれば空白だけの text はスキーマを通り、trim で null になる。
test.each([
	[{ text: '  \n ', fileIds: ['img'] }],
	[{ text: ' ', poll: { choices: ['a', 'b'] } }],
])('whitespace-only text with %j is stored as null', async input => {
	const { createNote, notes } = setup();
	await createNote(input);
	expect(notes[0].text).toBeNull();
});

test('missing or foreign attachments are indistinguishable and save nothing', async () => {
	const { createNote, notes, events } = setup(author, { files: [{ id: 'img', type: 'image/png' }] });
	await expect(createNote({ text: 'file', fileIds: ['img', 'foreign'] })).rejects.toMatchObject({ code: 'NO_SUCH_FILE' });
	expect(notes).toEqual([]);
	expect(events).toEqual(['files']);
});

// 本家 NoteCreateService.ts:300-420 の後に create() の 481-489 が来る。
test.each([
	[{ text: 'forbidden', fileIds: ['missing'], renoteId: 'x', poll: { choices: ['a', 'b'], expiresAt: 1 } }, 'NO_SUCH_FILE'],
	[{ text: 'forbidden', fileIds: ['img'], renoteId: 'x', poll: { choices: ['a', 'b'], expiresAt: 1 } }, 'NO_SUCH_RENOTE_TARGET'],
	[{ text: 'forbidden', fileIds: ['img'], poll: { choices: ['a', 'b'], expiresAt: 1 }, channelId: 'x' }, 'CANNOT_CREATE_ALREADY_EXPIRED_POLL'],
	[{ text: 'forbidden', poll: { choices: ['@probe@unknown.test', 'b'] } }, 'CONTAINS_PROHIBITED_WORDS'],
	[{ text: 'fine', poll: { choices: ['@probe@unknown.test', 'b'] } }, null],
	[{ text: 'fine', poll: { choices: ['#tag', 'b'] }, noExtractHashtags: true }, null],
] as const)('related checks precede word checks: %j', async (input, code) => {
	const { createNote, notes } = setup({ ...author, prohibitedWords: ['forbidden'] });
	if (code === null) {
		await createNote(input);
		expect(notes).toHaveLength(1);
		return;
	}
	await expect(createNote(input)).rejects.toMatchObject({ code });
	expect(notes).toEqual([]);
});

// 本家 notes/create.ts:227-231 と NoteCreateService.ts:404-411。
test.each([
	[{ choices: ['a', 'b'] }, false, null],
	[{ choices: ['a', 'b'], multiple: true, expiresAt: 0 }, true, null],
	[{ choices: ['a', 'b'], expiresAt: now }, false, now],
	[{ choices: ['a', 'b'], expiresAt: 1, expiredAfter: 600000 }, false, now + 600000],
])('poll %j stores multiple=%s and expiresAt=%s', async (poll, multiple, expiresAtMs) => {
	const { createNote, polls } = setup();
	await createNote({ text: 'poll', poll });
	expect(polls[0]).toMatchObject({ multiple, expiresAtMs });
});

test('a poll whose deadline is before the request time is rejected', async () => {
	const { createNote, notes } = setup();
	await expect(createNote({ text: 'poll', poll: { choices: ['a', 'b'], expiresAt: now - 1 } })).rejects.toMatchObject({ code: 'CANNOT_CREATE_ALREADY_EXPIRED_POLL' });
	expect(notes).toEqual([]);
});

// 本家 notes/create.ts:229 と NoteCreateService.ts:404-411: expiredAfter は要求開始の時刻から数え、期限は関連の取得後の時刻と比べる。
test('a relative poll deadline that passes while related records are read is rejected', async () => {
	const { createNote, notes } = setup(author, { checkedAt: now + 2 });
	await expect(createNote({ text: 'poll', poll: { choices: ['a', 'b'], expiredAfter: 1 } })).rejects.toMatchObject({ code: 'CANNOT_CREATE_ALREADY_EXPIRED_POLL' });
	expect(notes).toEqual([]);
});

// 本家は範囲外の値を Invalid Date にするため期限切れと判定せず、Poll の保存で失敗する。
test.each([-9_000_000_000_000_000, 9_000_000_000_000_000])('a poll deadline %d outside the Date range is not rejected as expired', async expiresAt => {
	const { createNote, polls } = setup();
	await createNote({ text: 'poll', poll: { choices: ['a', 'b'], expiresAt } });
	expect(polls[0].expiresAtMs).toBe(expiresAt);
});

// 本家 NoteCreateService.ts:704-726: Poll 行は補正後の公開範囲と作者の host を持ち、Note と同じ transaction で入る。
test('a poll is saved with its Note in one transaction and copies corrected Note facts', async () => {
	const { createNote, notes, polls, events } = setup({ ...author, sensitiveWords: ['needle'] });
	await createNote({ text: 'needle', poll: { choices: ['a', 'b', 'c'] } });
	expect(notes[0]).toMatchObject({ visibility: 'home', hasPoll: true });
	expect(polls).toEqual([{ noteId: 'new', choices: ['a', 'b', 'c'], multiple: false, expiresAtMs: null, votes: [0, 0, 0], noteVisibility: 'home', userId: 'author', userHost: null, channelId: null }]);
	expect(events).toEqual(['begin', 'tx:note', 'tx:poll', 'commit', 'render:new:author', 'after']);
});

// 本家 NoteCreateService.ts:819-834: 期限のある投票だけが投票終了ジョブの投入対象になる。
test.each([
	[{ choices: ['a', 'b'] }, null],
	[{ choices: ['a', 'b'], expiresAt: now + 60000 }, now + 60000],
	[{ choices: ['a', 'b'], expiredAfter: 60000 }, now + 60000],
])('post-save work receives the poll deadline of %j', async (poll, expected) => {
	const { createNote, after } = setup();
	await createNote({ text: 'poll', poll });
	expect(after).toEqual([expect.objectContaining({ noteId: 'new', pollExpiresAtMs: expected })]);
});

test('a failing poll insert surfaces before rendering or post-save work', async () => {
	const { createNote, events } = setup(author, { failPoll: true });
	await expect(createNote({ text: 'poll', poll: { choices: ['a', 'b'] } })).rejects.toThrow('poll insert failed');
	expect(events).toEqual(['begin', 'tx:note', 'tx:poll']);
});

const relationWorld: World = {
	notes: [
		related('public'), related('home', { visibility: 'home' }), related('local', { localOnly: true }),
		related('followers', { visibility: 'followers' }), related('ownFollowers', { userId: 'author', visibility: 'followers' }),
		related('specified', { visibility: 'specified', visibleUserIds: ['author'] }), related('ownSpecified', { userId: 'author', visibility: 'specified' }),
		related('pure', { text: null, renoteId: 'public' }), related('quote', { text: null, renoteId: 'public', replyId: 'public' }),
		related('blocker', { userId: 'blocker' }), related('closed', { channelId: 'closedCh' }), related('open', { channelId: 'openCh' }),
		related('archivedNote', { channelId: 'archivedCh' }), related('orphan', { channelId: 'goneCh' }),
		related('nested', { replyId: 'public', threadId: 'root' }), related('remote', { userId: 'remoteUser', userHost: 'remote.test' }),
	],
	blockings: [['blocker', 'author'], ['author', 'other']],
	channels: [{ id: 'closedCh', isSensitive: false, allowRenoteToExternal: false }, { id: 'openCh', isSensitive: false, allowRenoteToExternal: true }, { id: 'archivedCh', isSensitive: false, allowRenoteToExternal: true, isArchived: true }],
	remoteUsers: [{ id: 'remoteUser', uri: 'https://remote.test/users/r', username: 'r', host: 'remote.test' }],
	users: [
		{ id: 'carol', username: 'carol', host: null }, { id: 'bob', username: 'bob', host: null }, { id: 'author', username: 'author', host: null },
		{ id: 'other', username: 'other', host: null }, { id: 'remoteUser', username: 'r', host: 'remote.test' },
	],
};

// 本家 NoteCreateService.ts:320-420。Renote 対象→返信先→投票期限→channel の順に、最初の誤りを返す。
test.each([
	[{ renoteId: 'missing', replyId: 'missing' }, 'NO_SUCH_RENOTE_TARGET'],
	[{ renoteId: 'pure', text: 'quote' }, 'CANNOT_RENOTE_TO_A_PURE_RENOTE'],
	[{ renoteId: 'blocker' }, 'YOU_HAVE_BEEN_BLOCKED'],
	[{ renoteId: 'blocker', text: 'quote' }, 'YOU_HAVE_BEEN_BLOCKED'],
	[{ renoteId: 'followers' }, 'CANNOT_RENOTE_DUE_TO_VISIBILITY'],
	[{ renoteId: 'ownSpecified' }, 'CANNOT_RENOTE_DUE_TO_VISIBILITY'],
	[{ renoteId: 'closed', text: 'quote' }, 'CANNOT_RENOTE_OUTSIDE_OF_CHANNEL'],
	[{ renoteId: 'closed', channelId: 'openCh' }, 'CANNOT_RENOTE_OUTSIDE_OF_CHANNEL'],
	[{ renoteId: 'orphan' }, 'NO_SUCH_CHANNEL'],
	[{ renoteId: 'public', replyId: 'missing' }, 'NO_SUCH_REPLY_TARGET'],
	[{ replyId: 'pure', text: 'x' }, 'CANNOT_REPLY_TO_A_PURE_RENOTE'],
	[{ replyId: 'followers', text: 'x' }, 'CANNOT_REPLY_TO_AN_INVISIBLE_NOTE'],
	[{ replyId: 'specified', text: 'x' }, 'CANNOT_REPLY_TO_SPECIFIED_VISIBILITY_NOTE_WITH_EXTENDED_VISIBILITY'],
	[{ replyId: 'blocker', text: 'x' }, 'YOU_HAVE_BEEN_BLOCKED'],
	[{ replyId: 'missing', text: 'x', poll: { choices: ['a', 'b'], expiresAt: 1 } }, 'NO_SUCH_REPLY_TARGET'],
	[{ text: 'x', poll: { choices: ['a', 'b'], expiresAt: 1 }, channelId: 'missing' }, 'CANNOT_CREATE_ALREADY_EXPIRED_POLL'],
	[{ text: 'forbidden', channelId: 'archivedCh' }, 'NO_SUCH_CHANNEL'],
	[{ replyId: 'public', text: 'x', channelId: 'missing' }, 'NO_SUCH_CHANNEL'],
] as const)('relation checks %j fail with %s before saving', async (input, code) => {
	const { createNote, notes } = setup({ ...author, prohibitedWords: ['forbidden'] }, { world: relationWorld });
	await expect(createNote(input)).rejects.toMatchObject({ code });
	expect(notes).toEqual([]);
});

// 本家 NoteEntityService.isVisibleForMe と NoteCreateService.ts:338-349。逆方向のブロックは見ない。
test.each([
	[{ replyId: 'followers', text: 'x' }, { followings: [['author', 'other']] }],
	[{ replyId: 'followers', text: 'x' }, { notes: [related('followers', { visibility: 'followers', mentions: ['author'] })] }],
	[{ replyId: 'ownFollowers', text: 'x' }, {}],
	[{ renoteId: 'ownFollowers' }, {}],
	[{ renoteId: 'public', replyId: 'public' }, { blockings: [['author', 'other']] }],
	[{ replyId: 'quote', text: 'x' }, {}],
] as const)('relation %j is accepted with %j', async (input, extra) => {
	const { createNote, notes } = setup(author, { world: { ...relationWorld, ...extra } as World });
	await createNote(input);
	expect(notes).toHaveLength(1);
});

// 本家 NoteCreateService.ts:449-570。channel の強制の後で Renote 対象→返信先の順に公開範囲を狭め、localOnly は channel なしのときだけ継承する。
test.each([
	[{ renoteId: 'home' }, { visibility: 'home', localOnly: false, channelId: null }],
	[{ renoteId: 'ownFollowers', visibility: 'home' }, { visibility: 'followers', localOnly: false, channelId: null }],
	[{ replyId: 'ownSpecified', text: 'x', visibility: 'specified' }, { visibility: 'specified', visibleUserIds: ['author'], mentions: [] }],
	[{ replyId: 'local', text: 'x' }, { localOnly: true }],
	[{ renoteId: 'local' }, { localOnly: true }],
	[{ renoteId: 'home', channelId: 'openCh', visibility: 'specified' }, { visibility: 'home', localOnly: true, channelId: 'openCh' }],
	[{ replyId: 'open', text: 'x', channelId: 'closedCh' }, { channelId: 'openCh', localOnly: true, visibility: 'public', threadId: 'open' }],
	[{ replyId: 'public', text: 'x', channelId: 'openCh' }, { channelId: null, localOnly: false }],
	[{ replyId: 'archivedNote', text: 'x' }, { channelId: 'archivedCh', localOnly: true }],
	[{ text: 'needle', channelId: 'openCh' }, { visibility: 'public', channelId: 'openCh' }],
	[{ renoteId: 'open' }, { channelId: null, localOnly: false, renoteChannelId: 'openCh' }],
	[{ renoteId: 'public', text: '   ' }, { text: null, renoteId: 'public', mentions: [] }],
	[{ replyId: 'nested', text: 'x' }, { threadId: 'root', replyUserId: 'other', mentions: ['other'] }],
	[{ text: 'x', visibleUserIds: ['someone'] }, { visibility: 'public', visibleUserIds: [] }],
	[{ text: 'x', visibility: 'specified', visibleUserIds: ['bob'], channelId: 'openCh' }, { visibility: 'public', visibleUserIds: [], mentions: [] }],
	[{ text: 'x', visibility: 'home', visibleUserIds: ['bob'] }, { visibility: 'home', visibleUserIds: [], mentions: [] }],
	[{ text: 'x', visibility: 'specified', visibleUserIds: ['bob', 'someone'] }, { visibility: 'specified', visibleUserIds: ['bob'], mentions: ['bob'] }],
] as const)('input %j is corrected to %j', async (input, expected) => {
	const { createNote, notes } = setup({ ...author, sensitiveWords: ['needle'] }, { world: relationWorld });
	await createNote(input);
	expect(notes[0]).toMatchObject(expected);
});

test('a reply to a remote author stores the remote mention and denormalized reply and Renote columns', async () => {
	const { createNote, notes, polls } = setup(author, { world: relationWorld });
	await createNote({ replyId: 'remote', renoteId: 'open', channelId: 'openCh', poll: { choices: ['a', 'b'] } });
	expect(notes[0]).toMatchObject({
		replyId: 'remote', renoteId: 'open', threadId: 'remote', replyUserId: 'remoteUser', replyUserHost: 'remote.test', renoteUserId: 'other',
		renoteUserHost: null, renoteChannelId: 'openCh', channelId: null, mentions: ['remoteUser'],
		mentionedRemoteUsers: [{ uri: 'https://remote.test/users/r', username: 'r', host: 'remote.test' }],
	});
	expect(polls[0]).toMatchObject({ noteVisibility: 'public', channelId: null });
});

// 本家 NoteCreateService.ts:611-613,629-632: 返信先の作者もメンション数に数える。
test('the reply author counts toward the mention limit', async () => {
	const { createNote, notes } = setup({ ...author, mentionLimit: 0 }, { world: relationWorld });
	await expect(createNote({ replyId: 'public', text: 'x' })).rejects.toMatchObject({ code: 'CONTAINS_TOO_MANY_MENTIONS' });
	await createNote({ replyId: 'ownFollowers', text: 'x' });
	expect(notes).toHaveLength(1);
});

// 本家 NoteCreateService.ts:786-788,815-817,927-944。
test.each([
	[author, { replyId: 'public', renoteId: 'home', channelId: 'openCh' }, { repliedNoteId: 'public', renotedNoteId: 'home', channelId: null }],
	[author, { renoteId: 'ownFollowers' }, { repliedNoteId: null, renotedNoteId: null }],
	[{ ...author, isBot: true }, { renoteId: 'public' }, { renotedNoteId: null }],
	[{ ...author, isBot: true }, { replyId: 'public', text: 'x' }, { repliedNoteId: 'public' }],
	[author, { replyId: 'open', text: 'x' }, { repliedNoteId: 'open', channelId: 'openCh' }],
] as const)('post-save counts for %j and %j', async (facts, input, expected) => {
	const { createNote, after } = setup(facts, { world: relationWorld });
	await createNote(input);
	expect(after).toEqual([expect.objectContaining({ userId: 'author', ...expected })]);
});

// 本家 NoteCreateService.ts:590-609,661 と misc/extract-*.ts。
test('hashtags and emojis are extracted from text, CW and choices in that order with upstream limits', async () => {
	const { createNote, notes } = setup();
	const longTag = '😀'.repeat(129);
	const longEmoji = 'e'.repeat(101);
	await createNote({ text: `#B #b #${longTag} #${'😀'.repeat(128)} :e1: :E1: :e1: :${longEmoji}: \`#code :code:\``, cw: '#cw :cw:', poll: { choices: ['#Ｃhoice :choice:', 'x'] } });
	expect(notes[0]).toMatchObject({ tags: ['b', 'b', '😀'.repeat(128), 'cw', 'choice'], emojis: ['e1', 'E1', 'cw', 'choice'] });

	const many = setup();
	await many.createNote({ text: Array.from({ length: 33 }, (_, i) => `#t${i}`).join(' ') });
	expect(many.notes[0].tags).toEqual(Array.from({ length: 32 }, (_, i) => `t${i}`));
});

// 本家 NoteCreateService.ts:609,661。上限は正規化前の長さで判定するため、NFKC で伸びるタグは 128 文字を超えたまま保存へ渡る。
// varchar(128) の tags に入らず DB エラーになるのが本家の挙動（n3 の N3-HE-nfkc-expanding）。
test('the hashtag length limit is applied before normalization', async () => {
	const { createNote, notes } = setup();
	await createNote({ text: `#${'㍿'.repeat(128)} #${'㍿'.repeat(129)}` });
	expect(notes[0].tags).toEqual(['株式会社'.repeat(128)]);
});

test.each([
	[{ noExtractHashtags: true }, { tags: [], emojis: ['e'], mentions: ['bob'] }],
	[{ noExtractEmojis: true }, { tags: ['t'], emojis: [], mentions: ['bob'] }],
	[{ noExtractMentions: true }, { tags: ['t'], emojis: ['e'], mentions: [] }],
	[{ noExtractMentions: true, noExtractHashtags: true, noExtractEmojis: true }, { tags: [], emojis: [], mentions: [] }],
])('%j clears only the matching extraction', async (flags, expected) => {
	const { createNote, notes } = setup(author, { world: relationWorld });
	await createNote({ text: '#t :e: @bob', ...flags });
	expect(notes[0]).toMatchObject(expected);
});

// 本家 NoteCreateService.ts:1051-1064 と RemoteUserResolveService.ts:43-70,140-141。
test('mentions resolve local, self-host and registered remote accounts in order of appearance without duplicates', async () => {
	const { createNote, notes, accountReads } = setup(author, { world: relationWorld });
	await createNote({ text: '@Bob @nobody @R@REMOTE.TEST @bob@Example.COM @carol @bob' });
	expect(notes[0]).toMatchObject({
		mentions: ['bob', 'remoteUser', 'carol'],
		mentionedRemoteUsers: [{ uri: 'https://remote.test/users/r', username: 'r', host: 'remote.test' }],
	});
	expect(accountReads).toEqual([
		[{ usernameLower: 'bob', host: null }], [{ usernameLower: 'nobody', host: null }], [{ usernameLower: 'r', host: 'remote.test' }],
		[{ usernameLower: 'bob', host: null }], [{ usernameLower: 'carol', host: null }], [{ usernameLower: 'bob', host: null }],
	]);
});

// Resolution precedes reply/recipient augmentation and the mention-limit check.
test.each([
	[{ text: '@nobody@unknown.test forbidden' }, { ...author, prohibitedWords: ['forbidden'] }, 'CONTAINS_PROHIBITED_WORDS'],
	[{ text: '@bob @carol @nobody@unknown.test' }, { ...author, mentionLimit: 1 }, 'CONTAINS_TOO_MANY_MENTIONS'],
	[{ text: '@bob @carol' }, { ...author, mentionLimit: 1 }, 'CONTAINS_TOO_MANY_MENTIONS'],
] as const)('%j by %j is rejected with %s without saving', async (input, facts, code) => {
	const { createNote, notes, polls } = setup({ ...facts, prohibitedWords: [...facts.prohibitedWords] }, { world: relationWorld });
	await expect(createNote({ ...input, poll: { choices: ['a', 'b'] } })).rejects.toMatchObject({ code });
	expect([notes, polls]).toEqual([[], []]);
});

test('an unregistered remote mention is saved as text when mentions are not extracted', async () => {
	const { createNote, notes } = setup(author, { world: relationWorld });
	await createNote({ text: '@nobody@unknown.test', noExtractMentions: true });
	expect(notes[0]).toMatchObject({ text: '@nobody@unknown.test', mentions: [], mentionedRemoteUsers: [] });
});

// 本家 NoteCreateService.ts:300-302,611-627,667-671。指定宛先は DB の返却順（ここでは carol が先）のまま使う。
test('mentions list MFM users, then the reply author, then recipients; the reply author is appended to recipients', async () => {
	const { createNote, notes } = setup(author, { world: relationWorld });
	await createNote({ replyId: 'specified', text: '@carol', visibility: 'specified', visibleUserIds: ['bob', 'carol'] });
	expect(notes[0]).toMatchObject({ mentions: ['carol', 'other', 'bob'], visibleUserIds: ['carol', 'bob', 'other'] });
});

// 本家 NoteCreateService.ts:629-632。重複を除いた件数が上限を超えたら拒否し、ちょうど上限は許可する。
test.each([
	[{ text: '@bob @Bob @carol' }, null],
	[{ text: '@carol', visibility: 'specified', visibleUserIds: ['bob'] }, null],
	[{ text: '@carol', visibility: 'specified', visibleUserIds: ['bob', 'author'] }, 'CONTAINS_TOO_MANY_MENTIONS'],
	[{ replyId: 'public', text: '@carol' }, null],
	[{ replyId: 'public', text: '@carol @bob' }, 'CONTAINS_TOO_MANY_MENTIONS'],
	[{ replyId: 'public', text: '@other @carol' }, null],
] as const)('with mentionLimit 2, %j fails with %s', async (input, code) => {
	const { createNote, notes } = setup({ ...author, mentionLimit: 2 }, { world: relationWorld });
	if (code === null) {
		await createNote(input);
		expect(notes).toHaveLength(1);
		return;
	}
	await expect(createNote(input)).rejects.toMatchObject({ code });
	expect(notes).toEqual([]);
});

// 自分の Note への specified 返信で宛先へ足される自分は、メンション数に数えない。
test('a specified reply to an own Note adds the author as recipient without counting a mention', async () => {
	const { createNote, notes } = setup({ ...author, mentionLimit: 0 }, { world: relationWorld });
	await createNote({ replyId: 'ownSpecified', text: 'x', visibility: 'specified' });
	expect(notes[0]).toMatchObject({ visibleUserIds: ['author'], mentions: [] });
});

// 本家 NoteCreateService.ts:300-302 は他の確認より先に指定宛先を取得する。
test('recipients are read before attachments', async () => {
	const { createNote, events } = setup(author, { world: relationWorld });
	await createNote({ text: 'x', fileIds: ['img'], visibility: 'specified', visibleUserIds: ['bob'] });
	expect(events.slice(0, 2)).toEqual(['users', 'files']);
});

// Resolution errors omit one occurrence while preserving all literal contents.
test.each([
	{ text: '@nobody@unknown.test' }, { text: 'x', cw: '@nobody@unknown.test' },
	{ poll: { choices: ['@nobody@unknown.test', 'b'] } },
	{ text: '@bob @nobody@unknown.test', visibility: 'specified', visibleUserIds: ['carol'] },
])('failed remote acquisition preserves posting input %j', async input => {
	const world = setup(author, { world: relationWorld });
	await expect(world.createNote(input)).resolves.toEqual({ id: 'new' });
	expect(world.notes[0]).toMatchObject({ text: input.text ?? null, cw: 'cw' in input ? input.cw : null, mentions: input.visibility ? ['bob', 'carol'] : [] });
	if (input.poll) {
		expect(world.polls[0].choices).toEqual(input.poll.choices);
	}
});

const remoteGolden = JSON.parse(readFileSync(new URL('../../../../../docs/superpowers/compatibility/remote-user/observations.json', import.meta.url), 'utf8'));
test('mentions-independent-duplicates: each occurrence can fail before successful IDs are deduplicated', async () => {
	const fixture = remoteGolden.cases.find((c: { id: string; }) => c.id === 'mentions-independent-duplicates');
	let index = 0;
	const world = setup(author, {
		ports: {
			readByAccount: async account => {
				const outcome = fixture.input.outcomes[index++];
				if (outcome === 'failure') {
					throw new Error('first occurrence fails');
				}
				return { id: outcome, username: account.username, host: account.host, uri: `https://remote.test/${outcome}`, lastFetchedAtMs: now, isDeleted: false, tags: [] };
			},
		},
	});
	await world.createNote({ text: fixture.input.tokens.map((name: string) => `@${name}@remote.test`).join(' ') });
	expect(world.notes[0].mentions).toEqual(fixture.expected.result.map((u: { id: string; }) => u.id));
	expect(index).toBe(fixture.input.tokens.length);
});
test.each(['text', 'cw', 'poll'])('unknown remote success in %s is saved before reply and specified augmentation', async field => {
	const world = setup(author, {
		world: relationWorld, ports: {
			webfinger: async () => 'https://remote.test/new',
			acquireActor: async () => ({ kind: 'create', id: 'remoteNew', uri: 'https://remote.test/new', user: { tags: [] }, hashtagUser: { id: 'remoteNew', host: 'remote.test', tags: [] } } as never),
			insertActor: async () => ({ id: 'remoteNew', username: 'canonical', host: 'remote.test', uri: 'https://remote.test/new' }),
		},
	});
	const mention = '@new@remote.test';
	await world.createNote({ text: field === 'text' ? mention : 'kept', ...(field === 'cw' ? { cw: mention } : {}), ...(field === 'poll' ? { poll: { choices: [mention, 'b'] } } : {}), replyId: 'public', visibility: 'specified', visibleUserIds: ['bob'] });
	expect(world.notes[0].mentions).toEqual(['remoteNew', 'other', 'bob']);
});
test('authorization and noExtractMentions prevent acquisition I/O', async () => {
	let reads = 0;
	const world = setup(author, {
		ports: {
			readByAccount: async () => {
				reads++; throw new Error('network');
			},
		},
	});
	await expect(world.createNote({ text: '@a@remote.test' }, null)).rejects.toMatchObject({ code: 'CREDENTIAL_REQUIRED' });
	await world.createNote({ text: '@a@remote.test', noExtractMentions: true });
	expect(reads).toBe(0);
});

for (const id of ['actor-create-duplicate-uri', 'actor-create-duplicate-missing']) {
	test(`${id} recovers only a canonical URI row through the posting-owned transaction`, async () => {
		const fixture = remoteGolden.cases.find((c: { id: string; }) => c.id === id);
		const { validateActor, prepareActor, insertActor } = await import('../../../src/modules/federation/public.js');
		const material = validateActor({ type: 'Person', id: 'https://remote.test/users/a', preferredUsername: 'Alice', inbox: 'https://remote.test/inbox' }, 'https://remote.test/request');
		material.followingVisibility = material.followersVisibility = 'private';
		const plan = await prepareActor(material, null, Date.parse('2027-01-15T08:00:00Z'), 'new-user');
		const events: { op: string; args?: unknown; }[] = [];
		const scope: RemoteActorCreateScope = {
			insertUser: async user => {
				events.push({ op: 'User.save', args: user }); throw Object.assign(new Error('duplicate'), { code: '23505' });
			},
			insertProfile: async () => {
				throw Error('unexpected Profile');
			}, insertPublickey: async () => {
				throw Error('unexpected Key');
			},
		};
		const world = setup(author, {
			ports: {
				webfinger: async () => 'https://remote.test/request', acquireActor: async () => plan, insertActor,
				actorTransactions: {
					run: async work => {
						events.push({ op: 'transaction.begin' }); try {
							return await work(scope);
						} catch (error) {
							events.push({ op: 'transaction.rollback' }); throw error;
						}
					},
				},
				readByUri: async uri => {
					events.push({ op: 'User.find', args: { uri } }); return fixture.input.duplicateMissing ? null : { id: 'remote', username: 'Original', host: 'remote.test', uri, lastFetchedAtMs: now, isDeleted: false, tags: [] };
				},
			},
		});
		await world.createNote({ text: '@new@remote.test' });
		const { encode } = await import('../../helpers/remote-source.js');
		// Source's post-create media double emits an empty User.update; media acquisition remains explicitly excluded.
		expect(encode(events)).toEqual(fixture.expected.events.filter((event: { op: string; args?: { patch?: object; }; }) => !(event.op === 'User.update' && event.args?.patch && Object.keys(event.args.patch).length === 0)));
		expect(world.notes[0].mentions).toEqual(fixture.input.duplicateMissing ? [] : ['remote']);
	});
}

test('successful actor timestamp is chosen after acquisition finishes', async () => {
	const { validateActor, prepareActor } = await import('../../../src/modules/federation/public.js');
	let savedAt = 0;
	const options: NonNullable<Parameters<typeof setup>[1]> = {
		checkedAt: now, ports: {
			webfinger: async () => 'https://remote.test/users/timed',
			acquireActor: async (uri, existing, clock, id) => {
				options.checkedAt = now + 5000;
				const completedAt = typeof clock === 'function' ? clock() : clock;
				const newId = typeof id === 'function' ? id(completedAt) : id;
				const plan = await prepareActor(validateActor({ id: uri, type: 'Person', preferredUsername: 'timed', inbox: 'https://remote.test/inbox' }, uri), existing, completedAt, newId);
				savedAt = plan.user.lastFetchedAt.getTime();
				return plan;
			},
			insertActor: async (_scope, plan) => ({ id: plan.id, username: 'timed', host: 'remote.test', uri: plan.uri }),
		},
	};
	await setup(author, options).createNote({ text: '@timed@remote.test' });
	expect(savedAt).toBe(now + 5000);
});

function deferred<T>() {
	let resolve!: (value: T | PromiseLike<T>) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes; reject = no;
	});
	return { promise, resolve, reject };
}

test('canonical duplicate uses fetched tags without replacing canonical User.tags', async () => {
	const { validateActor, prepareActor } = await import('../../../src/modules/federation/public.js');
	const plan = await prepareActor(validateActor({ type: 'Person', id: 'https://remote.test/u', preferredUsername: 'Alice', inbox: 'https://remote.test/inbox', tag: [{ type: 'Hashtag', name: '#New' }] }, 'https://remote.test/u'), null, now, 'new');
	const canonical = { id: 'canonical', username: 'Alice', host: 'remote.test', uri: plan.uri, lastFetchedAtMs: now, isDeleted: false, tags: ['old'] };
	const starts: unknown[] = [];
	const world = setup(author, {
		ports: {
			webfinger: async () => plan.uri, acquireActor: async () => plan,
			actorTransactions: { run: async () => {
					throw Object.assign(Error('duplicate'), { code: '23505' });
				} }, readByUri: async () => canonical,
			startUserHashtags: (u, tags) => {
				starts.push({ id: u.id, old: u.tags, tags });
			},
		},
	});
	await world.createNote({ text: '@alice@remote.test' });
	expect(starts).toEqual([{ id: 'canonical', old: ['old'], tags: ['new'] }]);
	expect(canonical.tags).toEqual(['old']);
	expect(world.notes[0].mentions).toEqual(['canonical']);
});
test('refresh uses the canonical URI snapshot after WebFinger and before actor acquisition', async () => {
	const { validateActor, prepareActor, createActorRefresher } = await import('../../../src/modules/federation/public.js');
	const row = { id: 'remote', username: 'Alice', host: 'remote.test', uri: 'https://remote.test/u', lastFetchedAtMs: null, isDeleted: false, tags: ['account-old'] };
	const starts: unknown[] = [];
	const order: string[] = [];
	const start = (u: {
		tags: readonly string[];
	}, tags: readonly string[]) => {
		starts.push({ old: u.tags, tags });
	};
	const refresher = createActorRefresher({ updateUser: async () => true, updatePublickey: async () => { }, updateProfile: async () => { }, updateFollowing: async () => { } }, start);
	const world = setup(author, {
		ports: {
			readByAccount: async () => ({ ...row }), markAttempt: async () => { },
			webfinger: async () => {
				row.tags = ['uri-entry-old'];
				order.push('webfinger');
				return row.uri;
			},
			readByUri: async () => {
				order.push('uri');
				return { ...row, tags: [...row.tags] };
			},
			acquireActor: async (uri, existing) => {
				order.push('acquire');
				row.tags[0] = 'after-entry';
				return prepareActor(validateActor({ type: 'Person', id: uri, preferredUsername: 'Alice', inbox: 'https://remote.test/inbox', tag: [{ type: 'Hashtag', name: '#New' }] }, uri), existing, now, 'unused');
			}, refreshActor: refresher,
		},
	});
	await world.createNote({ text: '@alice@remote.test' });
	expect(order).toEqual(['webfinger', 'uri', 'acquire', 'uri']);
	expect(starts).toEqual([{ old: ['uri-entry-old'], tags: ['new'] }]);
});
const hashtagCreateCases: {
	id: string;
	input: {
		operation: string;
		fail?: string;
		duplicate?: boolean;
	};
	expected: {
		events: {
			op: string;
			args?: unknown;
		}[];
		result: {
			storedCanonicalTags: string[];
		};
	};
}[] = JSON.parse(readFileSync(new URL('../../../../../docs/superpowers/compatibility/remote-user/user-hashtags-observations.json', import.meta.url), 'utf8')).cases;
test.each(hashtagCreateCases.filter(c => c.input.operation === 'create'))('$id preserves pinned post-commit and duplicate launch while hashtag work is held', async (fixture) => {
	const { prepareActor, validateActor, insertActor } = await import('../../../src/modules/federation/public.js');
	const plan = await prepareActor(validateActor({ type: 'Person', id: 'https://remote.test/users/a', preferredUsername: 'Alice', inbox: 'https://remote.test/inbox', tag: [{ type: 'Hashtag', name: '#Ａ' }, { type: 'Hashtag', name: '#a' }], publicKey: { id: 'https://remote.test/key', publicKeyPem: 'test-key' } }, 'https://remote.test/users/a'), null, now, 'new-user');
	const events: {
		op: string;
		args?: unknown;
	}[] = [];
	const canonical = { id: 'remote', host: 'remote.test', username: 'Original', uri: plan.uri, tags: ['uri-entry-old'], lastFetchedAtMs: now, isDeleted: false };
	let started = false;
	let release!: () => void;
	const gate = new Promise<void>(resolve => {
		release = resolve;
	});
	const save = async (name: string) => {
		events.push({ op: name });
		if (fixture.input.fail === name) {
			throw Error(`${name} write failed`);
		}
		if (name === 'User' && fixture.input.duplicate) {
			throw Object.assign(Error('duplicate'), { code: '23505' });
		}
	};
	const world = setup(author, {
		ports: {
			webfinger: async () => plan.uri, acquireActor: async () => {
				events.push({ op: 'actor.resolve' });
				return plan;
			}, insertActor,
			actorTransactions: { run: async (work) => {
					events.push({ op: 'begin' });
					try {
						const result = await work({ insertUser: () => save('User'), insertProfile: () => save('Profile'), insertPublickey: () => save('Key') });
						events.push({ op: 'commit' });
						return result;
					} catch (e) {
						events.push({ op: 'rollback' });
						throw e;
					}
				} },
			readByUri: async () => {
				events.push({ op: 'canonical' });
				return canonical;
			},
			startUserHashtags: (user, tags) => {
				started = true;
				events.push({ op: 'hashtags', args: { id: user.id, host: user.host, oldTags: [...user.tags], tags: [...tags] } });
				void gate;
			},
		},
	});
	try {
		await world.createNote({ text: '@alice@remote.test' });
		// Posting omits a failed actor occurrence; compare source actor failure at that boundary.
		events.push({ op: 'actor.settled', args: { hashtagStarted: started, hashtagPending: started, ...(fixture.input.fail ? { error: `${fixture.input.fail} write failed` } : {}) } });
		// Source's empty post-create media update is outside this hashtag boundary.
		expect(events).toEqual(fixture.expected.events.filter(e => e.op !== 'media.stub.update'));
		expect(canonical.tags).toEqual(fixture.expected.result.storedCanonicalTags);
	} finally {
		release();
	}
});

// Original URI authority is independent from both account and canonical user hosts.
test.each([false, true])('actor instance launch follows commit/canonical and precedes hashtags (duplicate=%s)', async duplicate => {
	const { prepareActor, validateActor, insertActor } = await import('../../../src/modules/federation/public.js');
	const uri = 'https://ORIGIN.test/alias';
	const plan = await prepareActor(validateActor({ type: 'Person', id: uri, preferredUsername: 'alice', inbox: 'https://origin.test/inbox' }, uri), null, now, 'new');
	const order: string[] = [];
	const canonical = { id: 'canonical', username: 'alice', host: 'canonical.test', uri, tags: [], lastFetchedAtMs: now, isDeleted: false };
	const world = setup(author, {
		ports: {
			webfinger: async () => uri, acquireActor: async () => plan, insertActor,
			actorTransactions: {
				run: async work => {
					if (duplicate) {
						throw Object.assign(Error('duplicate'), { code: '23505' });
					}
					const result = await work({ insertUser: async () => { }, insertProfile: async () => { }, insertPublickey: async () => { } });
					order.push('commit'); return result;
				}
			},
			readByUri: async () => {
				order.push('canonical'); return canonical;
			},
			startActorInstanceRegistration: (host: string) => {
				order.push(`register:${host}`);
			},
			startUserHashtags: () => {
				order.push('hashtags');
			},
		} as Partial<RemoteUserPorts>
	});
	await world.createNote({ text: '@alice@account.test' });
	expect(world.notes[0].mentions).toEqual([duplicate ? 'canonical' : 'new']);
	expect(order).toEqual([duplicate ? 'canonical' : 'commit', 'register:origin.test', 'hashtags']);
});

test.each(['local', 'fresh', 'refresh', 'User', 'Profile', 'Key', 'missing-canonical'])('actor instance registration excludes %s', async scenario => {
	const { prepareActor, validateActor, insertActor } = await import('../../../src/modules/federation/public.js');
	const uri = 'https://remote.test/users/excluded';
	const plan = await prepareActor(validateActor({ type: 'Person', id: uri, preferredUsername: 'excluded', inbox: 'https://remote.test/inbox', publicKey: { id: uri + '#key', publicKeyPem: 'key' } }, uri), null, now, 'new');
	const row = { id: 'existing', username: 'excluded', host: scenario === 'local' ? null : 'remote.test', uri, tags: [], lastFetchedAtMs: scenario === 'refresh' ? null : now, isDeleted: false };
	const starts: string[] = [];
	const world = setup(author, {
		ports: {
			readByAccount: async () => ['fresh', 'refresh', 'local'].includes(scenario) ? row : null,
			webfinger: async () => uri, acquireActor: async () => plan, insertActor, markAttempt: async () => { }, refreshActor: async () => 'updated',
			readByUri: async () => scenario === 'missing-canonical' ? null : row,
			actorTransactions: {
				run: async work => {
					if (scenario === 'missing-canonical') {
						throw Object.assign(Error('duplicate'), { code: '23505' });
					}
					const save = async (table: string) => {
						if (scenario === table) {
							throw Error('rollback');
						}
					};
					return work({ insertUser: () => save('User'), insertProfile: () => save('Profile'), insertPublickey: () => save('Key') });
				}
			}, startActorInstanceRegistration: host => {
				starts.push(host);
			},
		}
	});
	await world.createNote({ text: scenario === 'local' ? '@excluded' : '@excluded@remote.test' });
	expect(starts).toEqual([]);
	expect(world.notes[0].mentions).toEqual(['local', 'fresh', 'refresh'].includes(scenario) ? ['existing'] : []);
});

const instanceCases: {
	id: string;
	input: { stats: boolean; duplicate?: boolean; missing?: boolean; fail?: string; gate?: string; origin?: string; canonicalHost?: string };
	expected: { result: { id: string | null }; events: { op: string; args?: { host?: string; criteria?: { id: string }; field?: string; amount?: number } }[] };
}[] = JSON.parse(readFileSync(new URL('../../../../../docs/superpowers/compatibility/remote-user/actor-instance-registration-observations.json', import.meta.url), 'utf8')).cases;
test.each(instanceCases)('$id consumes new source eligibility/host/increment projection through real caller and controller', async fixture => {
	const { prepareActor, validateActor, insertActor } = await import('../../../src/modules/federation/public.js');
	const { createActorInstanceRegistration } = await import('../../../src/composition/actor-instance-registration.js');
	const { createTestLogger: createLogger } = await import('../../helpers/logger.js');
	const input = fixture.input; const uri = input.origin ?? 'https://remote.test/users/a';
	const plan = await prepareActor(validateActor({ type: 'Person', id: uri, preferredUsername: 'Alice', inbox: new URL('/inbox', uri).href, publicKey: { id: uri + '#key', publicKeyPem: 'key' } }, uri), null, now, 'new-user');
	const gate = deferred<void>();
	const effects: { op: string; args: unknown }[] = [];
	const controller = createActorInstanceRegistration({
		fetchMetadata: async () => {},
		enabled: async () => input.stats,
		fetchOrRegister: async host => {
			effects.push({ op: 'register.start', args: { host } }); if (input.gate === 'register') {
				await gate.promise;
			} return { id: 'instance', host };
		},
		increment: async id => {
			effects.push({ op: 'increment.start', args: { criteria: { id }, field: 'usersCount', amount: 1 } }); if (input.gate === 'increment') {
				await gate.promise;
			}
		},
	}, createLogger('test', () => { }));
	const canonical = { id: 'canonical', username: 'Alice', host: input.canonicalHost ?? 'remote.test', uri, tags: [], lastFetchedAtMs: now, isDeleted: false };
	const world = setup(author, {
		ports: {
			webfinger: async () => uri, acquireActor: async () => plan, insertActor, startActorInstanceRegistration: controller.start,
			readByUri: async () => input.missing ? null : canonical,
			actorTransactions: {
				run: async work => {
					const save = async (name: string) => {
						if (input.fail === name) {
							throw Error(name + ' failed');
						} if (input.duplicate && name === 'User') {
							throw Object.assign(Error('duplicate'), { code: '23505' });
						}
					};
					return work({ insertUser: () => save('User'), insertProfile: () => save('Profile'), insertPublickey: () => save('Key') });
				}
			},
		}
	});
	try {
		await world.createNote({ text: '@alice@account.test' });
		expect(world.notes[0].mentions).toEqual(fixture.expected.result.id === null ? [] : [fixture.expected.result.id]);
		// Source and runtime have different Meta scheduling. Compare effects after drain,
		// preserving host/arguments and register-before-increment within this projection.
	} finally {
		gate.resolve(); await controller.idle();
	}
	expect(effects).toEqual(fixture.expected.events.filter(event => ['register.start', 'increment.start'].includes(event.op)));
});

// Catches an early return after canonical recovery, wrong target ID, or a detached image write.
test.each([false, true])('both-absent creation (canonical recovery=%s) waits for images after nonwaiting hashtags', async duplicate => {
	const { prepareActor, validateActor } = await import('../../../src/modules/federation/public.js');
	const plan = await prepareActor(validateActor({ type: 'Person', id: 'https://remote.test/canonical', preferredUsername: 'a', inbox: 'https://remote.test/inbox', tag: [{ type: 'Hashtag', name: '#new' }] }, 'https://remote.test/canonical'), null, now, 'attempted');
	const canonical = { id: 'canonical', username: 'a', host: 'remote.test', uri: plan.uri, tags: ['current'], lastFetchedAtMs: now, isDeleted: true };
	const events: unknown[] = [];
	let release!: () => void;
	const gate = new Promise<void>(resolve => {
		release = resolve;
	});
	const hashtags = new Promise<void>(() => {});
	const world = setup(author, { ports: {
		webfinger: async () => plan.uri, acquireActor: async () => plan,
		insertActor: async () => {
			if (duplicate) {
				throw Object.assign(Error('duplicate'), { code: '23505' });
			}
			return { ...canonical, id: 'attempted' };
		},
		readByUri: async () => canonical,
		startActorInstanceRegistration: host => {
			events.push(['instance', host]);
		},
		startUserHashtags: (user, tags) => {
			events.push(['hashtags', user.id, [...user.tags], [...tags]]);
			return hashtags;
		},
		clearActorImages: async id => {
			events.push(['images', id]);
			await gate;
		},
	} });
	let settled = false;
	const pending = world.createNote({ text: '@alias@remote.test' }).then(() => {
		settled = true;
	});
	try {
		await vi.waitFor(() => expect(events).toHaveLength(3));
		expect(settled).toBe(false);
		expect(world.notes).toEqual([]);
		expect(events).toEqual([['instance', 'remote.test'], ['hashtags', duplicate ? 'canonical' : 'attempted', duplicate ? ['current'] : ['new'], ['new']], ['images', duplicate ? 'canonical' : 'attempted']]);
	} finally {
		release();
		await pending;
	}
	expect(world.notes[0].mentions).toEqual([duplicate ? 'canonical' : 'attempted']);
});

test.each([false, true])('image write failure is caught and diagnosed, mention survives (duplicate=%s)', async duplicate => {
	const { prepareActor, validateActor } = await import('../../../src/modules/federation/public.js');
	const plan = await prepareActor(validateActor({ type: 'Person', id: 'https://remote.test/a', preferredUsername: 'a', inbox: 'https://remote.test/inbox' }, 'https://remote.test/a'), null, now, 'attempted');
	const canonical = { id: 'canonical', username: 'a', host: 'remote.test', uri: plan.uri, tags: [], lastFetchedAtMs: now, isDeleted: false };
	const failure = Error('image write failed');
	const diagnostics: unknown[] = [];
	const world = setup(author, { ports: {
		webfinger: async () => plan.uri, acquireActor: async () => plan,
		insertActor: async () => {
			if (duplicate) {
				throw Object.assign(Error('duplicate'), { code: '23505' });
			}
			return { ...canonical, id: plan.id };
		},
		readByUri: async () => canonical,
		clearActorImages: async () => {
			throw failure;
		},
		reportActorImageFailure: (id, error) => {
			diagnostics.push([id, error]);
		},
	} });
	await world.createNote({ text: '@alias@remote.test' });
	expect(world.notes[0].mentions).toEqual([duplicate ? 'canonical' : 'attempted']);
	expect(diagnostics).toEqual([[duplicate ? 'canonical' : 'attempted', failure]]);
});

test.each(['present', 'failed-create', 'fresh', 'local', 'refresh'])('%s does not run post-create image clearing', async mode => {
	const { prepareActor, validateActor } = await import('../../../src/modules/federation/public.js');
	const facts = { id: 'stored', username: 'a', host: 'remote.test', uri: 'https://remote.test/a', tags: [], lastFetchedAtMs: mode === 'refresh' ? null : now, isDeleted: false };
	const plan = await prepareActor(validateActor({ type: 'Person', id: facts.uri, preferredUsername: 'a', inbox: 'https://remote.test/inbox', ...(mode === 'present' ? { icon: { url: 'https://remote.test/icon' } } : {}) }, facts.uri), null, now, 'attempted');
	let clears = 0;
	const world = setup(author, { ports: {
		readByAccount: async () => ['fresh', 'refresh'].includes(mode) ? facts : null,
		webfinger: async () => facts.uri, acquireActor: async () => plan,
		localId: () => mode === 'local' ? facts.id : null, readLocal: async () => facts,
		readByUri: async () => facts, markAttempt: async () => {}, refreshActor: async () => 'updated',
		insertActor: async () => {
			if (mode === 'failed-create') {
				throw Error('transaction failed');
			}
			return facts;
		},
		clearActorImages: async () => {
			clears++;
		},
	} });
	await world.createNote({ text: '@alias@remote.test' });
	expect(clears).toBe(0);
	expect(world.notes[0].mentions).toEqual(mode === 'failed-create' ? [] : [facts.id]);
});
