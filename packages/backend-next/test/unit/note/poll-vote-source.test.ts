/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';
import { describe, expect, test } from 'vitest';
import { createAccessRequest } from '../../../src/modules/access/public.js';
import { apContext, createDeliverQuestionUpdate, renderVote } from '../../../src/modules/federation/public.js';
import { createPollVote, PollVoteError } from '../../../src/modules/note/public.js';
import type { NoteActivityMaterials } from '../../../src/modules/federation/public.js';
import type { PollVoteNote, PollVotePorts, PollVoteRow } from '../../../src/modules/note/public.js';

const revision = '8e07cf085adf7009583d234a208e30436f020e26';
const upstream = process.env.BACKEND_NEXT_UPSTREAM_PATH ?? fileURLToPath(new URL('../../../../../', import.meta.url));
const now = Date.UTC(2026, 11, 13);
const selfUrl = 'https://local.test';
const noteUri = 'https://remote.test/notes/poll';
const owner = { uri: 'https://remote.test/users/author', inbox: 'https://remote.test/inbox' };

class Clock extends Date {
	constructor(at = now) {
		super(at);
	}
}

function source(file: string) {
	const path = `packages/backend/src/${file}.ts`;
	const text = execFileSync('git', ['-C', upstream, 'show', `${revision}:${path}`], { encoding: 'utf8' });
	return ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
}

function compile<T>(code: string, globals = {}): T {
	const js = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
	return vm.runInNewContext(js, { Date: Clock, ...globals }) as T;
}

function compileMethod<T>(file: ts.SourceFile, member: ts.MethodDeclaration): T {
	const parameters = member.parameters.map(parameter => parameter.name.getText(file)).join(', ');
	const async = member.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.AsyncKeyword) ? 'async ' : '';
	return compile<T>(`(${async}function(${parameters}) ${member.body!.getText(file)})`);
}

function method<T>(file: ts.SourceFile, name: string): T {
	const declaration = file.statements.find(ts.isClassDeclaration)!;
	const member = declaration.members.find((node): node is ts.MethodDeclaration => ts.isMethodDeclaration(node) && node.name.getText(file) === name)!;
	return compileMethod<T>(file, member);
}

function insertOneMethod() {
	const file = source('models/_');
	const repository = file.statements.filter(ts.isVariableStatement).flatMap(statement => [...statement.declarationList.declarations])
		.find(declaration => declaration.name.getText(file) === 'miRepository')!.initializer as ts.SatisfiesExpression;
	const member = (repository.expression as ts.ObjectLiteralExpression).properties.find((node): node is ts.MethodDeclaration =>
		ts.isMethodDeclaration(node) && node.name.getText(file) === 'insertOne')!;
	return compileMethod<SourceMethod<[PollVoteRow], Promise<PollVoteRow>>>(file, member);
}

type Context = Record<string, unknown>;
type SourceMethod<Args extends unknown[], Result> = (this: Context, ...args: Args) => Result;

function endpoint() {
	const file = source('server/api/endpoints/notes/polls/vote');
	const meta = file.statements.filter(ts.isVariableStatement).flatMap(statement => [...statement.declarationList.declarations])
		.find(declaration => declaration.name.getText(file) === 'meta')!.initializer!;
	const ctor = file.statements.find(ts.isClassDeclaration)!.members.find(ts.isConstructorDeclaration)!;
	const statement = ctor.body!.statements.find((node): node is ts.ExpressionStatement => ts.isExpressionStatement(node)
		&& ts.isCallExpression(node.expression) && node.expression.expression.kind === ts.SyntaxKind.SuperKeyword)!;
	const callback = (statement.expression as ts.CallExpression).arguments[2] as ts.ArrowFunction;
	return compile<SourceMethod<[object, object], Promise<void>>>(`(async function(ps, me) ${callback.body.getText(file)})`, {
		meta: compile(`(${meta.getText(file)})`),
		ApiError: class extends Error {
			constructor(readonly definition: { code: string; id: string }) {
				super(definition.code);
			}
		},
	});
}

function observationError(error: unknown): { code: string; id: string } | { message: string } {
	if (error instanceof PollVoteError) {
		return { code: error.code, id: error.definition.id };
	}
	if (error != null && typeof error === 'object' && 'definition' in error) {
		const { code, id } = error.definition as { code: string; id: string };
		return { code, id };
	}
	return { message: error instanceof Error ? error.message : String(error) };
}

describe('fixed upstream vote source', () => {
	type VoteScenario = { note?: Partial<PollVoteNote> | null; following?: boolean; expired?: number; choice?: number; blocked?: boolean; multiple?: boolean; votes?: number[]; persistedChoice?: number; fail?: 're-read' | 'tally' | 'owner' };
	const cases: [string, VoteScenario][] = [
		['missing note', { note: null }],
		['invisible before checking poll', { note: { visibility: 'specified', hasPoll: false } }],
		['visible to named voters', { note: { visibility: 'specified', visibleUserIds: ['viewer'] } }],
		['invisible followers note', { note: { visibility: 'followers' } }],
		['visible to a follower', { note: { visibility: 'followers' }, following: true }],
		['visible to mentioned voters', { note: { visibility: 'followers', mentions: ['viewer'] } }],
		['visible to the reply recipient', { note: { visibility: 'followers', replyUserId: 'viewer' } }],
		['no poll before block', { note: { hasPoll: false }, blocked: true }],
		['block before expiry', { blocked: true, expired: -1 }],
		['expiry before invalid choice', { expired: -1, choice: -1 }],
		['accepts the exact deadline', { expired: 0 }],
		['rejects invalid choice', { choice: 2 }],
		['rejects another single choice', { votes: [1] }],
		['rejects repeated multiple choice', { multiple: true, votes: [0] }],
		['accepts a new multiple choice', { multiple: true, votes: [1] }],
		['remote vote bypasses localOnly update restriction', { note: { userHost: 'remote.test', localOnly: true, uri: noteUri }, choice: 1 }],
		['federates the saved choice and streams the requested choice', { note: { userHost: 'remote.test', uri: noteUri }, choice: 1, persistedChoice: 0 }],
		['does not tally or start effects after failed vote re-read', { note: { userHost: 'remote.test', uri: noteUri }, fail: 're-read' }],
		['does not start effects after failed tally', { fail: 'tally' }],
		['remote owner lookup can fail after stream', { note: { userHost: 'remote.test', uri: noteUri }, fail: 'owner' }],
	];

	test.each(cases)('%s', async (_name, scenario) => {
		const note: PollVoteNote | null = scenario.note === null ? null : {
			id: 'note', userId: 'author', userHost: null, hasPoll: true, localOnly: false, uri: null,
			visibility: 'public', visibleUserIds: [], replyUserId: null, mentions: [], ...scenario.note,
		};
		const poll = { noteId: 'note', expiresAt: scenario.expired === undefined ? null : new Date(now + scenario.expired), choices: ['a', 'b'], multiple: scenario.multiple ?? false };
		const params = { noteId: 'note', choice: scenario.choice ?? 0 };
		const user = { id: 'viewer', host: null };
		const sourceTrace: unknown[] = [];
		const nextTrace: unknown[] = [];
		const repository = (trace: unknown[]) => {
			let stored: PollVoteRow;
			return {
				async insert(row: PollVoteRow) {
					trace.push(['insert', row]);
					stored = { ...row, choice: scenario.persistedChoice ?? row.choice };
					return { identifiers: [{ id: row.id }] };
				},
				async findOneOrFail({ where }: { where: { id: string } }) {
					trace.push(['re-read', where]);
					if (scenario.fail === 're-read') {
						throw new Error('vote lookup failed');
					}
					return stored;
				},
			};
		};
		const sourceVotes = repository(sourceTrace);
		const nextVotes = repository(nextTrace);
		const tally = (trace: unknown[]) => async (choice: number, noteId: string) => {
			trace.push(['tally', choice, noteId]);
			if (scenario.fail === 'tally') {
				throw new Error('tally failed');
			}
		};
		const readOwner = async () => {
			if (scenario.fail === 'owner') {
				throw new Error('owner failed');
			}
			return owner;
		};

		const literalRenderer = method<SourceMethod<[object, PollVoteRow, PollVoteNote, object, typeof owner], Record<string, unknown>>>(source('core/activitypub/ApRendererService'), 'renderVote');
		const isVisibleForMe = method<SourceMethod<[PollVoteNote, string], Promise<boolean>>>(source('core/entities/NoteEntityService'), 'isVisibleForMe');
		const receiver = {
			getterService: { async getNote() {
				if (note === null) {
					throw Object.assign(new Error('No such note.'), { id: '9725d0ce-ba28-4dde-95a7-2cbb2c15de24' });
				}
				return note;
			} },
			noteEntityService: {
				isVisibleForMe,
				followingsRepository: { count: () => scenario.following ? 1 : 0 },
				usersRepository: { findOneByOrFail: () => user },
			},
			userBlockingService: { checkBlocked: () => scenario.blocked ?? false },
			pollsRepository: { findOneByOrFail: () => poll, query: (_sql: string, [index, noteId]: [number, string]) => tally(sourceTrace)(index, noteId) },
			pollVotesRepository: { ...sourceVotes, findBy: () => (scenario.votes ?? []).map(choice => ({ choice })), insertOne: insertOneMethod() },
			usersRepository: { findOneByOrFail: readOwner },
			idService: { gen: (timestamp: number) => `vote-${timestamp}` },
			globalEventService: { publishNoteStream: (_note: unknown, type: string, body: object) => sourceTrace.push([type, body]) },
			apRendererService: {
				config: { url: selfUrl },
				userEntityService: { genLocalUserUri: (id: string) => `${selfUrl}/users/${id}` },
				addContext: (activity: object) => ({ '@context': apContext, ...activity }),
				renderVote: literalRenderer,
			},
			queueService: { deliver: (actor: { id: string }, activity: object, to: string, shared: boolean) => sourceTrace.push(['direct', actor.id, activity, to, shared]) },
			pollService: { deliverQuestionUpdate: (noteId: string) => sourceTrace.push(['update', noteId]) },
		};
		const ports: PollVotePorts = {
			readActor: async () => ({ isSuspended: false, isAdministrator: false, isModerator: false, movedToUri: null, host: null }),
			readNote: async () => note,
			isFollowing: async () => scenario.following ?? false,
			isBlocked: async () => scenario.blocked ?? false,
			readPoll: async () => poll,
			readChoices: async () => scenario.votes ?? [],
			async insertVote(row) {
				const result = await nextVotes.insert(row);
				return nextVotes.findOneOrFail({ where: result.identifiers[0] });
			},
			incrementVotes: (noteId, choice) => tally(nextTrace)(choice + 1, noteId),
			readOwner,
			newId: timestamp => `vote-${timestamp}`,
			publishVote: (_note, { choice, userId }) => nextTrace.push(['pollVoted', { choice, userId }]),
			deliverRemoteVote: (material, row, name, actor) => nextTrace.push(['direct', row.userId, renderVote({
				userId: row.userId, voteId: row.id, ownerUri: actor.uri, noteUri: material.uri, name,
			}, selfUrl, now), actor.inbox, false]),
			deliverQuestionUpdate: noteId => nextTrace.push(['update', noteId]),
		};
		const capture = async (run: () => Promise<void>) => {
			try {
				await run();
				return null;
			} catch (error) {
				return observationError(error);
			}
		};
		const fromSource = await capture(() => endpoint().call(receiver, params, user));
		const access = createAccessRequest({ requireCredential: true, kind: 'write:votes' }, { native: true, userId: user.id });
		const fromNext = await capture(() => createPollVote(ports)(access, params, () => now));
		expect(fromNext).toEqual(fromSource);
		expect(nextTrace).toEqual(sourceTrace);
	});

	test.each([[false, null], [true, null], [false, 'remote.test']] as const)('Question Update localOnly=%s authorHost=%s', async (localOnly, host) => {
		const file = source('core/activitypub/ApRendererService');
		const renderUpdate = method<SourceMethod<[object, object], object>>(file, 'renderUpdate');
		const deliverQuestionUpdate = method<SourceMethod<[string], Promise<void>>>(source('core/PollService'), 'deliverQuestionUpdate');
		const note = { id: 'poll', userId: 'author', localOnly };
		const object = { type: 'Question' };
		const sourceCalls: unknown[] = [];
		const nextCalls: unknown[] = [];
		await deliverQuestionUpdate.call({
			notesRepository: { findOneBy: () => note },
			usersRepository: { findOneBy: () => ({ id: note.userId, host }) },
			userEntityService: { isLocalUser: () => host === null },
			apRendererService: {
				renderNote: () => object,
				config: { url: selfUrl },
				renderUpdate,
				userEntityService: { genLocalUserUri: (id: string) => `${selfUrl}/users/${id}` },
				addContext: (activity: object) => ({ '@context': apContext, ...activity }),
			},
			apDeliverManagerService: { deliverToFollowers: (_user: unknown, activity: object) => sourceCalls.push(['followers', activity]) },
			relayService: { deliverToRelays: (_user: unknown, activity: object) => sourceCalls.push(['relay', activity]) },
		}, note.id);
		const record = (target: string, { object: rendered, ...activity }: Record<string, unknown>) => {
			expect(rendered).toMatchObject(object);
			nextCalls.push([target, { ...activity, object }]);
		};
		const materials: NoteActivityMaterials = {
			note: { id: note.id, userId: note.userId, createdAtMs: now, text: 'poll?', cw: null, visibility: 'public', replyId: null,
				renoteId: null, renoteUserHost: null, fileIds: [], hasPoll: true, tags: [], mentionedRemoteUsers: [] },
			reply: null, renote: null, mentionedUsers: [], files: [], emojis: [],
			poll: { choices: ['a', 'b'], multiple: false, votes: [1, 0], expiresAtMs: null },
		};
		await createDeliverQuestionUpdate({
			readNote: async () => ({ ...note, readMaterials: async () => materials }),
			readAuthor: async () => ({ host }),
			readFollowerInboxes: async () => [],
			deliverToRelays: async (_user, activity) => record('relay', activity),
			enqueue: async ({ activity }) => record('followers', activity),
			selfUrl, currentTime: () => now,
		})(note.id);
		expect(nextCalls.sort()).toEqual(sourceCalls.sort());
	});
});
