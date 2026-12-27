/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { AccessDenied, compileInput, requireCredential } from '../access/public.js';
import { ClipError } from './public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';

export type ClipMembershipOperation = 'add-note' | 'remove-note' | 'favorite' | 'unfavorite';
export interface ClipMembershipPorts {
	readActor(id: string): Promise<AccessFacts & { movedToUri: string | null }>;
	limit(id: string): Promise<void>;
	find(id: string, userId?: string): Promise<{ id: string; userId: string; isPublic: boolean } | null>;
	readLimit(id: string): Promise<number>;
	countNotes(id: string): Promise<number>;
	insertMembership(row: { id: string; clipId: string; noteId: string }): Promise<'duplicate' | 'missing-note' | void>;
	removeMembership(clipId: string, noteId: string): Promise<boolean>;
	touch(id: string, now: number): void;
	adjustCount(noteId: string, delta: 1 | -1): void;
	updated(id: string): void;
	findFavorite(clipId: string, userId: string): Promise<{ id: string } | null>;
	insertFavorite(row: { id: string; clipId: string; userId: string }): Promise<void>;
	removeFavorite(id: string): Promise<void>;
	newId(now: number): string;
	now(): number;
}
export class ClipMembershipError extends ClipError {
	constructor(code: string, id: string, message: string, readonly info?: object) {
		super(code, id, message);
	}
}
const id = { type: 'string', format: 'misskey:id' };
const referenceInput = compileInput<{ clipId: string }>({ type: 'object', properties: { clipId: id }, required: ['clipId'] });
const noteInput = compileInput<{ clipId: string; noteId: string }>({ type: 'object', properties: { clipId: id, noteId: id }, required: ['clipId', 'noteId'] });
const missingClip = { 'add-note': 'd6e76cc0-a1b5-4c7c-a287-73fa9c716dcf', 'remove-note': 'b80525c6-97f7-49d7-a42d-ebccd49cfd52', favorite: '4c2aaeae-80d8-4250-9606-26cb1fdb77a5', unfavorite: '2603966e-b865-426c-94a7-af4a01241dc1' };
const missingNote = { 'add-note': 'fc8c0b49-c7a3-4664-a0a6-b418d386bb8b', 'remove-note': 'aff017de-190e-434b-893e-33a9ff5049d8' };

export function createClipMembership(ports: ClipMembershipPorts) {
	return {
		async execute(operation: ClipMembershipOperation, access: AccessRequest, raw: unknown) {
			const actor = requireCredential(access.credential);
			if (operation === 'add-note') {
				await ports.limit(actor.userId);
			}
			const facts = await ports.readActor(actor.userId);
			if (facts.isSuspended) {
				throw new AccessDenied('YOUR_ACCOUNT_SUSPENDED');
			}
			if (facts.movedToUri) {
				throw new ClipMembershipError('YOUR_ACCOUNT_MOVED', '56f20ec9-fd06-4fa5-841b-edd6d7d4fa31', 'You have moved your account.');
			}
			access.authorizeFacts(facts);
			const membership = operation === 'add-note' || operation === 'remove-note';
			const input = membership ? noteInput(raw) : referenceInput(raw);
			const clip = await ports.find(input.clipId, membership ? actor.userId : undefined);
			if (!clip || (operation === 'favorite' && clip.userId !== actor.userId && !clip.isPublic)) {
				throw new ClipMembershipError('NO_SUCH_CLIP', missingClip[operation], 'No such clip.');
			}
			if (operation === 'add-note') {
				const noteId = (input as ReturnType<typeof noteInput>).noteId;
				if (await ports.countNotes(clip.id) >= await ports.readLimit(actor.userId)) {
					throw new ClipMembershipError('TOO_MANY_CLIP_NOTES', 'f0dba960-ff73-4615-8df4-d6ac5d9dc118', 'You cannot add notes to the clip any more.');
				}
				const result = await ports.insertMembership({ id: ports.newId(ports.now()), clipId: clip.id, noteId });
				if (result === 'duplicate') {
					throw new ClipMembershipError('ALREADY_CLIPPED', '734806c4-542c-463a-9311-15c512803965', 'The note has already been clipped.');
				}
				if (result === 'missing-note') {
					throw new ClipMembershipError('NO_SUCH_NOTE', missingNote[operation], 'No such note.');
				}
				// Source starts these independent writes after membership, without awaiting them.
				ports.touch(clip.id, ports.now());
				ports.adjustCount(noteId, 1);
				ports.updated(clip.id);
				return;
			}
			if (operation === 'remove-note') {
				const noteId = (input as ReturnType<typeof noteInput>).noteId;
				if (!await ports.removeMembership(clip.id, noteId)) {
					throw new ClipMembershipError('NO_SUCH_NOTE', missingNote[operation], 'No such note.');
				}
				ports.adjustCount(noteId, -1);
				ports.updated(clip.id);
				return;
			}
			const favorite = await ports.findFavorite(clip.id, actor.userId);
			if (operation === 'favorite') {
				if (favorite) {
					throw new ClipMembershipError('ALREADY_FAVORITED', '92658936-c625-4273-8326-2d790129256e', 'The clip has already been favorited.');
				}
				await ports.insertFavorite({ id: ports.newId(ports.now()), clipId: clip.id, userId: actor.userId });
			} else {
				if (!favorite) {
					throw new ClipMembershipError('NOT_FAVORITED', '90c3a9e8-b321-4dae-bf57-2bf79bbcc187', 'You have not favorited the clip.');
				}
				await ports.removeFavorite(favorite.id);
			}
		},
	};
}
