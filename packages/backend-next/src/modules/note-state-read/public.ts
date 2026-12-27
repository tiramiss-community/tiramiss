/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { compileInput, requireCredential } from '../access/public.js';
import { isVisibleForViewer, mergeReactions, populateEmojis } from '../note/public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
import type { NoteFacts } from '../note/public.js';

export type DeltaNote = Pick<NoteFacts, 'id' | 'userId' | 'userHost' | 'visibility' | 'visibleUserIds' | 'replyUserId' | 'mentions' | 'reactions'>;
export interface NoteDeltaMaterials {
	buffered: ReadonlyMap<string, Record<string, number>>;
	emojiUrls: Map<string, string>;
	localHost: string;
}
export interface NoteStateReadPorts {
	readActor(userId: string): Promise<AccessFacts>;
	readStateNote(id: string): Promise<{ id: string; threadId: string | null }>;
	hasFavorite(userId: string, noteId: string): Promise<boolean>;
	hasThreadMute(userId: string, threadId: string): Promise<boolean>;
	readSettings(): Promise<{ ugcVisibilityForVisitor: string; enableReactionsBuffering: boolean }>;
	readDeltaNotes(ids: readonly string[]): Promise<DeltaNote[]>;
	readViewer(userId: string, authorIds: readonly string[]): Promise<{ host: string | null; followedAuthorIds: ReadonlySet<string> }>;
	readDeltaMaterials(ids: readonly string[], notes: readonly DeltaNote[], buffering: boolean): Promise<NoteDeltaMaterials>;
}
const stateInput = compileInput<{ noteId: string }>({ type: 'object', properties: { noteId: { type: 'string', format: 'misskey:id' } }, required: ['noteId'] });
const bulkInput = compileInput<{ noteIds: string[] }>({ type: 'object', properties: { noteIds: { type: 'array', items: { type: 'string', format: 'misskey:id' }, minItems: 1, maxItems: 100 } }, required: ['noteIds'] });

export function createNoteStateRead(ports: NoteStateReadPorts) {
	return {
		async state(access: AccessRequest, raw: unknown) {
			const actor = requireCredential(access.credential);
			access.authorizeFacts(await ports.readActor(actor.userId));
			const { noteId } = stateInput(raw);
			const note = await ports.readStateNote(noteId);
			const [isFavorited, isMutedThread] = await Promise.all([
				ports.hasFavorite(actor.userId, note.id),
				ports.hasThreadMute(actor.userId, note.threadId ?? note.id),
			]);
			return { isFavorited, isMutedThread };
		},
		async bulk(access: AccessRequest, raw: unknown) {
			const { noteIds } = bulkInput(raw);
			const viewerId = access.credential?.userId ?? null;
			const settings = await ports.readSettings();
			if (viewerId === null && settings.ugcVisibilityForVisitor === 'none') {
				return [];
			}
			const fetched = await ports.readDeltaNotes(noteIds);
			const viewer = viewerId === null ? null : await ports.readViewer(viewerId, [...new Set(fetched.map(note => note.userId))]);
			const notes = fetched.filter(note => isVisibleForViewer(note, viewerId === null ? null : { id: viewerId, host: viewer!.host }, viewer?.followedAuthorIds.has(note.userId) ?? false));
			// fetchDiffs uses stored visibility only, including guest/local and sign-in-author behavior.
			const materials = await ports.readDeltaMaterials(noteIds, notes, settings.enableReactionsBuffering);
			return notes.map(note => {
				const reactions = mergeReactions(note.reactions, materials.buffered.get(note.id) ?? {});
				const names = Object.keys(reactions).filter(name => name.startsWith(':') && name.includes('@') && !name.includes('@.')).map(name => name.replaceAll(':', ''));
				return { id: note.id, reactions, reactionEmojis: populateEmojis(names, note.userHost, { emojiUrls: materials.emojiUrls, localHost: materials.localHost }, true) };
			});
		},
	};
}
