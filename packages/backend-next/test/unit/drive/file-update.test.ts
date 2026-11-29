/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { createAccessRequest, InputInvalid } from '../../../src/modules/access/public.js';
import { createDriveFileMutations } from '../../../src/modules/drive/file-update.js';
import { DriveFileError } from '../../../src/modules/drive/files.js';
const directory = new URL('../../../../../docs/superpowers/compatibility/drive-file-update/', import.meta.url);
type Row = { id: string; userId: string | null; folderId: string | null; name: string; isSensitive: boolean; comment: string | null };
const corpus = JSON.parse(readFileSync(new URL('corpus.json', directory), 'utf8')) as {
	rows: Row[]; folders: { id: string; userId: string }[];
	cases: { id: string; operation: 'update' | 'moveBulk'; input: unknown; actor: string; fail?: string; always?: boolean }[];
};
const observations = JSON.parse(readFileSync(new URL('observations.json', directory), 'utf8')) as { cases: { id: string; expected: unknown }[] };
for (const c of corpus.cases) {
	test(`fixed upstream mutation ${c.id}`, async () => {
		const rows = structuredClone(corpus.rows);
		const events: unknown[] = []; const audits: unknown[] = []; const trace: string[] = [];
		const application = createDriveFileMutations({
			now: () => 0,
			async isModerator(id) {
				return id === 'mod';
			},
			async requireFolder(id, userId) {
				if (!corpus.folders.some(row => row.id === id && row.userId === userId)) {
					throw Error('folder missing');
				}
			},
			async readActor(id) {
				return { isSuspended: false, isModerator: id === 'mod', isAdministrator: false };
			},
			async readFile(id) {
				return structuredClone(rows.find(row => row.id === id) ?? null);
			},
			async readAlwaysMarkNsfw(id) {
				trace.push('policy'); return !!c.always && id !== 'mod';
			},
			async folderExists(id, userId) {
				return corpus.folders.some(row => row.id === id && (userId === null || row.userId === userId));
			},
			async update(id, values) {
				trace.push('save'); if (c.fail === 'save') {
					throw Error('save failed');
				} Object.assign(rows.find(row => row.id === id)!, values);
			},
			async move(ids, folderId, userId) {
				trace.push('save'); for (const row of rows.filter(row => ids.includes(row.id) && row.userId === userId)) {
					row.folderId = folderId;
				}
			},
			async pack(id) {
				trace.push('pack'); if (c.fail === 'pack') {
					throw Error('pack failed');
				} return structuredClone(rows.find(row => row.id === id)!);
			},
			publish(userId, body) {
				trace.push('event'); events.push({ userId, type: 'fileUpdated', body });
			},
			async readOwner(id) {
				trace.push('owner'); if (c.fail === 'owner') {
					throw Error('owner missing');
				} return { username: id, host: null };
			},
			audit(entry) {
				trace.push('audit'); audits.push(entry);
			},
		});
		let result: unknown; let error: unknown;
		try {
			result = await application[c.operation](createAccessRequest({ requireCredential: true, kind: 'write:drive' }, { userId: c.actor, native: true }), structuredClone(c.input), 0);
		} catch (e) {
			error = e instanceof InputInvalid ? { code: 'INVALID_PARAM' } : e instanceof DriveFileError ? { code: e.code, id: e.id } : { message: (e as Error).message };
		}
		expect(JSON.parse(JSON.stringify({ ...(result === undefined ? {} : { result }), ...(error ? { error } : {}), rows, events, audits, trace }))).toEqual(observations.cases.find(row => row.id === c.id)!.expected);
	});
}
