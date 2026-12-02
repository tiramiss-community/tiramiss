/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
interface TicketIdentity { id: string; code: string }

export function createTicketNormalizer(saved: readonly TicketIdentity[], fixtures: readonly TicketIdentity[]) {
	const fixtureIds = new Set(fixtures.map(row => row.id));
	const generated = saved.filter(row => !fixtureIds.has(row.id)).sort((a, b) => a.id.localeCompare(b.id));
	const ids = new Map(generated.map((row, index) => [row.id, `generated-${index + 1}`]));
	const codes = new Map(generated.map((row, index) => [row.code, `RANDOM-${index + 1}__${row.code.slice(8)}`]));

	function normalize(value: unknown): unknown {
		if (Array.isArray(value)) {
			return value.map(normalize);
		}
		if (value && typeof value === 'object') {
			return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
				(key === 'createdBy' || key === 'usedBy') && item ? { id: item.id, username: item.username }
					: key === 'id' && typeof item === 'string' ? ids.get(item) ?? item
						: key === 'code' && typeof item === 'string' ? codes.get(item) ?? item : normalize(item)]));
		}
		return value;
	}

	return normalize;
}

/** Compare only the order pinned SQL defines; keep distinct timestamps and null placement visible. */
export function compareUsedAtTies(input: object, result: unknown): unknown {
	if (!('sort' in input) || !['+usedAt', '-usedAt'].includes(String(input.sort)) || !result || typeof result !== 'object' || !('result' in result) || !Array.isArray(result.result)) {
		return result;
	}
	const rows = [...result.result] as { id: string; usedAt: string | null }[];
	let start = 0;
	while (start < rows.length) {
		let end = start + 1;
		while (end < rows.length && rows[end].usedAt === rows[start].usedAt) {
			end++;
		}
		rows.splice(start, end - start, ...rows.slice(start, end).sort((a, b) => a.id.localeCompare(b.id)));
		start = end;
	}
	return { ...result, result: rows };
}
