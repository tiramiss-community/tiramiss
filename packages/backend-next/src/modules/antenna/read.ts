/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { AccessDenied, compileInput, requireCredential } from '../access/public.js';
import { packJoinedNotePage } from '../note/joined-note-page.js';
import { planPagination } from '../shared/pagination.js';
import { AntennaError } from './public.js';
import type { TransactionRunner } from '../../application/transaction.js';
import type { AntennaRow } from './public.js';
import type { AccessRequest } from '../access/public.js';
import type { JoinedNotePage } from '../note/joined-note-page.js';
import type { PaginationInput } from '../shared/pagination.js';

interface AntennaNotesInput extends PaginationInput {
	antennaId: string;
	limit: number;
}

const id = { type: 'string', format: 'misskey:id' };
const notesInput = compileInput<AntennaNotesInput>({
	type: 'object',
	properties: {
		antennaId: id,
		limit: { type: 'integer', minimum: 1, maximum: 100, default: 10 },
		sinceId: id,
		untilId: id,
		sinceDate: { type: 'integer' },
		untilDate: { type: 'integer' },
	},
	required: ['antennaId'],
});
const removeInput = compileInput<{ antennaId: string; noteId: string }>({
	type: 'object',
	properties: { antennaId: id, noteId: id },
	required: ['antennaId', 'noteId'],
});

type AntennaActivitySnapshot = AntennaRow & { expression: string | null };
type ActiveAntennaState = { isActive: true; lastUsedAt: Date };

export interface AntennaActivityScope {
	lockOwned(antennaId: string, userId: string): Promise<AntennaActivitySnapshot | null>;
	updateActivity(antennaId: string, userId: string, activity: ActiveAntennaState): Promise<void>;
}

export interface AntennaReadPorts {
	readActor(userId: string): Promise<{ isSuspended: boolean; movedToUri: string | null }>;
	isOwned(antennaId: string, userId: string): Promise<boolean>;
	activityTransactions: TransactionRunner<AntennaActivityScope>;
	publishActivation(antenna: AntennaActivitySnapshot): Promise<void>;
	trackActivity(work: Promise<void>): void;
	readList(antennaId: string): Promise<string[]>;
	removeCandidate(antennaId: string, noteId: string): Promise<void>;
	readPage(ids: readonly string[], userId: string, now: number): Promise<JoinedNotePage>;
	newId(time: number): string;
	now(): number;
}

export function createAntennaRead(ports: AntennaReadPorts) {
	async function markUsed(antennaId: string, userId: string, time: number): Promise<void> {
		const activated = await ports.activityTransactions.run(async scope => {
			const antenna = await scope.lockOwned(antennaId, userId);
			if (antenna === null) {
				return;
			}

			const activity = { isActive: true, lastUsedAt: new Date(Math.max(time, antenna.lastUsedAt.getTime())) } as const;
			await scope.updateActivity(antennaId, userId, activity);
			if (!antenna.isActive) {
				return { ...antenna, ...activity };
			}
		});

		if (activated) {
			await ports.publishActivation(activated);
		}
	}

	async function requireOwned(antennaId: string, userId: string) {
		if (!await ports.isOwned(antennaId, userId)) {
			throw new AntennaError('NO_SUCH_ANTENNA', '850926e0-fd3b-49b6-b69a-b28a5dbd82fe', 'No such antenna.');
		}
	}

	return async (operation: 'notes' | 'remove-note', access: AccessRequest, raw: unknown) => {
		const { userId } = requireCredential(access.credential);
		const actor = await ports.readActor(userId);
		if (actor.isSuspended) {
			throw new AccessDenied('YOUR_ACCOUNT_SUSPENDED');
		}
		if (operation === 'remove-note' && actor.movedToUri) {
			throw new AntennaError('YOUR_ACCOUNT_MOVED', '56f20ec9-fd06-4fa5-841b-edd6d7d4fa31', 'You have moved your account.');
		}
		access.authorizeFacts({ ...actor, isModerator: false, isAdministrator: false });

		if (operation === 'remove-note') {
			const { antennaId, noteId } = removeInput(raw);
			await requireOwned(antennaId, userId);
			await ports.removeCandidate(antennaId, noteId);
			return;
		}

		const { antennaId, limit, sinceId, untilId, sinceDate, untilDate } = notesInput(raw);
		const page = planPagination({
			untilId: untilId ?? (untilDate ? ports.newId(untilDate) : undefined),
			sinceId: sinceId ?? (sinceDate ? ports.newId(sinceDate) : undefined),
		}, ports.newId);
		await requireOwned(antennaId, userId);
		ports.trackActivity(markUsed(antennaId, userId, ports.now()));
		const compare = (a: string, b: string) => {
			const result = a === b ? 0 : a < b ? -1 : 1;
			return page.order === 'ASC' ? result : -result;
		};
		const ids = (await ports.readList(antennaId))
			.filter(id => (!page.sinceId || id > page.sinceId) && (!page.untilId || id < page.untilId))
			.sort(compare)
			.slice(0, limit);
		if (ids.length === 0) {
			return [];
		}

		const { roots, reader } = await ports.readPage(ids, userId, ports.now());
		const ordered = [...roots].sort((a, b) => compare(a.note.id, b.note.id));
		return packJoinedNotePage({ roots: ordered, reader }, userId, ports.now(), ports.newId);
	};
}
