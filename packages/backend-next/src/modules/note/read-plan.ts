/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import type { NoteFacts } from './model.js';

type NoteReadRoot = { id: string; detail: boolean };

function scope(frontier: NoteReadRoot[]) {
	return { frontier, visited: new Set<string>(), expanded: new Set<string>() };
}

export async function readNotePlan(
	roots: readonly (string | NoteReadRoot)[],
	read: (ids: readonly string[]) => Promise<NoteFacts[]>,
	{ maxDepth = 64, maxNotes = 256, perRoot = false }: { maxDepth?: number; maxNotes?: number; perRoot?: boolean } = {},
): Promise<Map<string, NoteFacts>> {
	const notes = new Map<string, NoteFacts>();
	const fetched = new Set<string>();
	const normalizedRoots = roots.map(root => typeof root === 'string' ? { id: root, detail: true } : root);
	// Each root can own its budget while the entire page shares the same batched fetches.
	const scopes = perRoot ? normalizedRoots.map(root => scope([root])) : [scope(normalizedRoots)];
	while (scopes.some(current => current.frontier.length > 0)) {
		const missing = new Set<string>();
		for (const current of scopes) {
			for (const { id } of current.frontier) {
				current.visited.add(id);
				if (!fetched.has(id)) {
					missing.add(id);
				}
			}
			if (current.visited.size > maxNotes) {
				throw new Error('NOTE_READ_BUDGET');
			}
		}
		if (missing.size > 0) {
			for (const id of missing) {
				fetched.add(id);
			}
			for (const note of await read([...missing])) {
				notes.set(note.id, note);
			}
		}

		for (const current of scopes) {
			const next: NoteReadRoot[] = [];
			for (const { id, detail } of current.frontier) {
				const note = notes.get(id);
				if (!note || !detail || current.expanded.has(id)) {
					continue;
				}
				current.expanded.add(id);
				if (note.replyId) {
					next.push({ id: note.replyId, detail: false });
				}
				if (note.renoteId) {
					next.push({ id: note.renoteId, detail: true });
				}
			}
			current.frontier = next;
		}
	}

	const heights = new Map<string, number>();
	const visiting = new Set<string>();
	const height = (id: string): number => {
		if (!notes.has(id)) {
			return 0;
		}
		if (visiting.has(id)) {
			throw new Error('NOTE_REFERENCE_CYCLE');
		}
		const cached = heights.get(id);
		if (cached !== undefined) {
			return cached;
		}
		visiting.add(id);
		if (visiting.size > maxDepth) {
			throw new Error('NOTE_READ_BUDGET');
		}
		const note = notes.get(id)!;
		const value = 1 + Math.max(note.replyId && notes.has(note.replyId) ? 1 : 0, note.renoteId ? height(note.renoteId) : 0);
		visiting.delete(id);
		if (value > maxDepth) {
			throw new Error('NOTE_READ_BUDGET');
		}
		heights.set(id, value);
		return value;
	};
	for (const { id, detail } of normalizedRoots) {
		if (detail) {
			height(id);
		}
	}
	return notes;
}
