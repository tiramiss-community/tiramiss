/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createHostRules } from '../federation/public.js';
import { noteVisibility, shouldHideNote } from './visibility.js';
import { mergeReactions, normalizeReaction } from './reactions.js';
import type { JsonObject, NoteViewMaterials } from './model.js';

class NoteMaterialMissing extends Error {}

export function populateEmojis(names: readonly string[], host: string | null, materials: Pick<NoteViewMaterials, 'emojiUrls' | 'localHost'>, keepEmptyUrls = false): Record<string, string> {
	const rules = createHostRules(materials.localHost);
	return Object.fromEntries(names.flatMap(value => {
		const match = value.match(/^([-\w]+)(?:@([\w.-]+))?$/);
		if (!match) {
			return [];
		}
		const target = rules.emojiHost(match[2], host);
		if (target === null) {
			return [];
		}
		const url = materials.emojiUrls.get(`${match[1]}@${target}`);
		return (keepEmptyUrls ? url !== undefined : !!url) ? [[value, url!]] : [];
	}));
}

export function renderPinnedNotes(
	batches: readonly { ids: readonly string[]; materials: NoteViewMaterials }[],
	viewerId: string | null,
	now: number,
	oldestRecentId: string,
) {
	// The pin query joins each root Note only. Keep the same root hints across
	// batches so a quote sees its target's hint if that Note is also pinned.
	const buffered = new Map(batches.flatMap(({ ids, materials }) => ids.flatMap(id => {
		const pending = materials.buffered.get(id);
		return pending ? [[id, pending] as const] : [];
	})));
	const emojiUrls = new Map(batches.flatMap(({ materials }) => [...materials.emojiUrls]));
	const reactionHints = new Map<string, string>();
	for (const { ids, materials } of batches) {
		for (const id of ids) {
			const note = materials.notes.get(id);
			if (!note || viewerId === null || id >= oldestRecentId) {
				continue;
			}
			const pending = buffered.get(id);
			const reactionCount = [...Object.values(note.reactions), ...Object.values(pending?.deltas ?? {})].reduce((sum, count) => sum + count, 0);
			if (reactionCount === 0) {
				continue;
			}
			const pairs = pending?.pairs ?? [];
			const reaction = reactionCount <= note.reactionPairs.length + pairs.length
				? (pairs.find(pair => pair.split('/')[0] === viewerId) ?? note.reactionPairs.find(pair => pair.startsWith(viewerId)))?.split('/')[1]
				: materials.myReactions.get(id);
			if (reaction) {
				reactionHints.set(id, reaction);
			}
		}
	}
	return batches.flatMap(({ ids, materials }) => {
		const pinnedMaterials = { ...materials, buffered, emojiUrls };
		return ids.flatMap(id => materials.notes.has(id) ? [{ id, view: renderNote(id, pinnedMaterials, viewerId, now, true, { reactionHints }) }] : []);
	});
}

export function renderNote(id: string, materials: NoteViewMaterials, viewerId: string | null, now: number, detail = true, options: { skipHide?: boolean; withReactionAndUserPairCache?: boolean; reactionHints?: ReadonlyMap<string, string> } = {}): JsonObject {
	const note = materials.notes.get(id);
	if (!note) {
		throw new NoteMaterialMissing('NOTE_MISSING');
	}
	const author = materials.authors.get(note.userId);
	if (!author) {
		throw new NoteMaterialMissing('NOTE_AUTHOR_MISSING');
	}
	const buffered = materials.buffered.get(id);
	const reactions = mergeReactions(note.reactions, buffered?.deltas ?? {});
	const reactionCount = Object.values(reactions).reduce((a, b) => a + b, 0);
	const pairs = [...note.reactionPairs, ...(buffered?.pairs ?? [])];
	const reaction = options.reactionHints ? options.reactionHints.get(id) : viewerId && reactionCount > 0
		? reactionCount <= pairs.length
			? pairs.find(pair => pair.startsWith(viewerId))?.split('/')[1]
			: note.createdAtMs + 2000 > now ? undefined : materials.myReactions.get(id)
		: undefined;
	const reply = detail && note.replyId ? renderNoteOrNull(note.replyId, materials, viewerId, now, false, options) : undefined;
	const renote = detail && note.renoteId ? renderNoteOrNull(note.renoteId, materials, viewerId, now, true, options) : undefined;
	const channel = note.channelId ? materials.channels.get(note.channelId) : undefined;
	const visibility = noteVisibility(note, author, now);
	const result: JsonObject = {
		id, createdAt: new Date(note.createdAtMs).toISOString(), userId: note.userId, user: author.view,
		text: note.name && (note.url ?? note.uri) ? `【${note.name}】\n${(note.text ?? '').trim()}\n\n${note.url ?? note.uri}` : note.text,
		cw: note.cw, visibility, localOnly: note.localOnly, reactionAcceptance: note.reactionAcceptance,
		...(note.visibility === 'specified' ? { visibleUserIds: [...note.visibleUserIds] } : {}),
		...(options.withReactionAndUserPairCache ? { reactionAndUserPairCache: pairs } : {}),
		renoteCount: note.renoteCount, repliesCount: note.repliesCount, reactionCount, reactions,
		reactionEmojis: populateEmojis(Object.keys(reactions).filter(x => x.startsWith(':') && x.includes('@') && !x.includes('@.')).map(x => x.replaceAll(':', '')), note.userHost, materials),
		...(note.userHost !== null ? { emojis: populateEmojis(note.emojis, note.userHost, materials) } : {}),
		...(note.tags.length > 0 ? { tags: [...note.tags] } : {}),
		fileIds: [...note.fileIds], files: note.fileIds.flatMap(fileId => materials.files.has(fileId) ? [materials.files.get(fileId)!] : []),
		replyId: note.replyId, renoteId: note.renoteId,
		...(note.channelId ? { channelId: note.channelId } : {}), ...(channel ? { channel } : {}),
		...(note.mentions.length > 0 ? { mentions: [...note.mentions] } : {}),
		...(note.hasPoll ? { hasPoll: true } : {}), ...(note.uri !== null ? { uri: note.uri } : {}), ...(note.url !== null ? { url: note.url } : {}),
		...(detail ? { clippedCount: note.clippedCount, ...(reply !== undefined ? { reply } : {}), ...(renote !== undefined ? { renote } : {}),
			...(reaction && reactionCount > 0 ? { myReaction: normalizeReaction(reaction) } : {}) } : {}),
	};
	if (detail && note.hasPoll) {
		const poll = materials.polls.get(id);
		if (!poll) {
			throw new NoteMaterialMissing('NOTE_POLL_MISSING');
		}
		const myChoices = new Set(viewerId ? poll.multiple ? poll.myChoices : poll.myChoices.slice(0, 1) : []);
		result.poll = { multiple: poll.multiple, expiresAt: poll.expiresAt,
			choices: poll.choices.map((text, index) => ({ text, votes: poll.votes[poll.choices.indexOf(text)], isVoted: myChoices.has(index) })) };
	}
	if (!options.skipHide && shouldHideNote(note, author, viewerId, { visibility, replyAuthorId: reply?.userId as string | undefined,
		isFollowing: materials.followedAuthorIds.has(note.userId), visitorsAllowed: materials.ugcVisibilityForVisitor !== 'none', now })) {
		delete result.visibleUserIds;
		delete result.poll;
		Object.assign(result, { fileIds: [], files: [], text: null, cw: null, isHidden: true });
	}
	return result;
}

export function renderNoteOrNull(id: string, materials: NoteViewMaterials, viewerId: string | null, now: number, detail: boolean, options?: Parameters<typeof renderNote>[5]): JsonObject | null {
	try {
		return renderNote(id, materials, viewerId, now, detail, options);
	} catch (error) {
		// The upstream packer also returns null when the referenced note's poll or author is missing.
		if (error instanceof NoteMaterialMissing) {
			return null;
		}
		throw error;
	}
}
