/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { compileInput, requireCredential } from '../access/public.js';
import type { TransactionRunner } from '../../application/transaction.js';
import type { AccessRequest } from '../access/public.js';
import type { JsonObject, NoteFacts } from '../note/public.js';

type Operation = 'pin' | 'unpin';
type PinErrorReason = 'missing' | 'limit' | 'duplicate' | 'moved';

export class UserPinError extends Error {
	constructor(readonly reason: PinErrorReason) {
		super(reason);
	}
}

const parseInput = compileInput<{ noteId: string }>({
	type: 'object',
	properties: { noteId: { type: 'string', format: 'misskey:id' } },
	required: ['noteId'],
});

export interface UserPinChange {
	userId: string;
	noteId: string;
	type: 'Add' | 'Remove';
}

type OwnedNote = Pick<NoteFacts, 'visibility' | 'localOnly'>;
type ReadOwnNote = (userId: string, noteId: string) => Promise<OwnedNote | null>;

export interface UserPinScope {
	lockUser(userId: string): Promise<void>;
	readOwnNote: ReadOwnNote;
	readPinIds(userId: string): Promise<string[]>;
	readPinLimit(id: string, now: number): Promise<number>;
	insertPin(id: string, userId: string, noteId: string): Promise<void>;
}

interface UserPinPorts {
	pinTransactions: TransactionRunner<UserPinScope>;
	readOwnNote: ReadOwnNote;
	removePin(userId: string, noteId: string): Promise<void>;
	readActor(id: string): Promise<{ host: string | null; isSuspended: boolean; movedToUri: string | null }>;
	newId(): string;
	startDelivery(change: UserPinChange): void;
	readResponse(userId: string, now: number): Promise<JsonObject>;
}

async function requireOwnNote(read: ReadOwnNote, userId: string, noteId: string): Promise<OwnedNote> {
	const note = await read(userId, noteId);
	if (note === null) {
		throw new UserPinError('missing');
	}
	return note;
}

export function createUserPins(ports: UserPinPorts) {
	return async (operation: Operation, access: AccessRequest, input: unknown, now: number): Promise<JsonObject> => {
		const { userId } = requireCredential(access.credential);
		const actor = await ports.readActor(userId);
		if (operation === 'pin' && !actor.isSuspended && actor.movedToUri) {
			throw new UserPinError('moved');
		}
		access.authorize({ isSuspended: actor.isSuspended, isModerator: false, isAdministrator: false });
		const { noteId } = parseInput(input);
		let note: OwnedNote;
		if (operation === 'pin') {
			note = await ports.pinTransactions.run(async scope => {
				await scope.lockUser(userId);
				const owned = await requireOwnNote(scope.readOwnNote, userId, noteId);
				const pins = await scope.readPinIds(userId);
				if (pins.length >= await scope.readPinLimit(userId, now)) {
					throw new UserPinError('limit');
				}
				if (pins.includes(noteId)) {
					throw new UserPinError('duplicate');
				}
				await scope.insertPin(ports.newId(), userId, noteId);
				return owned;
			});
		} else {
			note = await requireOwnNote(ports.readOwnNote, userId, noteId);
			await ports.removePin(userId, noteId);
		}

		if (actor.host === null && !note.localOnly && (note.visibility === 'public' || note.visibility === 'home')) {
			ports.startDelivery({ userId, noteId, type: operation === 'pin' ? 'Add' : 'Remove' });
		}
		return ports.readResponse(userId, now);
	};
}
