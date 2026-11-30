/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { MiNote } from 'backend-upstream/entities';
import { IsNull, LessThan, Not, QueryFailedError } from 'typeorm';
import type { DataSource } from 'typeorm';
import type { CleanRemoteNotesDependencies, CleanupCandidate, CleanupWindow } from '../../modules/maintenance/public.js';

/** Recursive root/tree anti-join follows the pinned upstream cleaner. */
export function createRemoteNoteCleanupStore(db: DataSource): Pick<CleanRemoteNotesDependencies, 'minimumRoot' | 'candidates' | 'nextRoots' | 'deleteNotes' | 'errorCode'> {
	const notesRepository = db.getRepository(MiNote);
	const removalCriteria = [
		'note."id" < :newestLimit',
		'note."clippedCount" = 0',
		'note."pageCount" = 0',
		'note."userHost" IS NOT NULL',
		'NOT EXISTS (SELECT 1 FROM user_note_pining WHERE "noteId" = note."id")',
		'NOT EXISTS (SELECT 1 FROM note_favorite WHERE "noteId" = note."id")',
		'NOT EXISTS (SELECT 1 FROM note_reaction INNER JOIN "user" ON note_reaction."userId" = "user".id WHERE note_reaction."noteId" = note."id" AND "user"."host" IS NULL)',
	].join(' AND ');

	const candidateNotesCteName = 'candidate_notes';

	// tree walk down all root notes, short-circuit when the first unremovable note is found
	const candidateNotesQueryBase = notesRepository.createQueryBuilder('note')
		.select('note."id"', 'id')
		.addSelect('note."replyId"', 'replyId')
		.addSelect('note."renoteId"', 'renoteId')
		.addSelect('note."id"', 'rootId')
		.addSelect('TRUE', 'isRemovable')
		.addSelect('TRUE', 'isBase')
		.where('note."id" > :cursorLeft')
		.andWhere(removalCriteria)
		.andWhere({ replyId: IsNull(), renoteId: IsNull() });

	const candidateNotesQueryInductive = notesRepository.createQueryBuilder('note')
		.select('note.id', 'id')
		.addSelect('note."replyId"', 'replyId')
		.addSelect('note."renoteId"', 'renoteId')
		.addSelect('parent."rootId"', 'rootId')
		.addSelect(removalCriteria, 'isRemovable')
		.addSelect('FALSE', 'isBase')
		.innerJoin(candidateNotesCteName, 'parent', 'parent."id" = note."replyId" OR parent."id" = note."renoteId"')
		.where('parent."isRemovable" = TRUE');

	// A note tree can be deleted if there are no unremovable rows with the same rootId.
	//
	// `candidate_notes` will have the following structure after recursive query (some columns omitted):
	// After performing a LEFT JOIN with `candidate_notes` as `unremovable`,
	// the note tree containing unremovable notes will be anti-joined.
	// For removable rows, the `unremovable` columns will have `NULL` values.
	// | id  | rootId | isRemovable |
	// |-----|--------|-------------|
	// | aaa | aaa    | TRUE        |
	// | bbb | aaa    | FALSE       |
	// | ccc | aaa    | FALSE       |
	// | ddd | ddd    | TRUE        |
	// | eee | ddd    | TRUE        |
	// | fff | fff    | TRUE        |
	// | ggg | ggg    | FALSE       |
	//
	const candidateNotesQuery = ({ limit }: { limit: number }) => db.createQueryBuilder()
		.select(`"${candidateNotesCteName}"."id"`, 'id')
		.addSelect('unremovable."id" IS NULL', 'isRemovable')
		.addSelect(`BOOL_OR("${candidateNotesCteName}"."isBase")`, 'isBase')
		.addCommonTableExpression(
			`((SELECT "base".* FROM (${candidateNotesQueryBase.orderBy('note.id', 'ASC').limit(limit).getQuery()}) AS "base") UNION ${candidateNotesQueryInductive.getQuery()})`,
			candidateNotesCteName,
			{ recursive: true },
		)
		.from(candidateNotesCteName, candidateNotesCteName)
		.leftJoin(candidateNotesCteName, 'unremovable', `unremovable."rootId" = "${candidateNotesCteName}"."rootId" AND unremovable."isRemovable" = FALSE`)
		.groupBy(`"${candidateNotesCteName}"."id"`)
		.addGroupBy('unremovable."id" IS NULL');

	return {
		async minimumRoot(newestLimit) {
			return (await notesRepository.createQueryBuilder('note').select('MIN(note.id)', 'minId')
				.where({ id: LessThan(newestLimit), userHost: Not(IsNull()), replyId: IsNull(), renoteId: IsNull() })
				.getRawOne<{ minId: string | null }>())?.minId ?? null;
		},
		candidates: (window: CleanupWindow) => candidateNotesQuery(window).setParameters(window).getRawMany<CleanupCandidate>(),
		async nextRoots(window) {
			const rows = await notesRepository.createQueryBuilder('note').select('note.id', 'id')
				.where('note.id > :cursorLeft').andWhere('note.id < :newestLimit')
				.andWhere('note."userHost" IS NOT NULL').andWhere({ replyId: IsNull(), renoteId: IsNull() })
				.orderBy('note.id', 'ASC').limit(window.limit).setParameters(window).getRawMany<{ id: string }>();
			return rows.map(row => row.id);
		},
		async deleteNotes(ids) {
			await notesRepository.delete(ids);
		},
		errorCode: error => error instanceof QueryFailedError ? error.driverError?.code as string | undefined : undefined,
	};
}
