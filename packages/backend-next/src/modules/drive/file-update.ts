/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { compileInput, requireCredential } from '../access/public.js';
import { DriveFileError } from './files.js';
import { validateFileName } from './files-public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
import type { ModerationLogEntry } from '../audit/public.js';
export interface DriveFileMutationRow {
	id: string; userId: string | null; isSensitive: boolean;
}
export interface DriveFileChanges {
	name?: string; comment?: string | null; isSensitive?: boolean; folderId?: string | null;
}
export interface DriveFileMutationPorts {
	readActor(id: string, now: number): Promise<AccessFacts>;
	isModerator(id: string, now: number): Promise<boolean>;
	now(): number;
	readFile(id: string): Promise<DriveFileMutationRow | null>;
	readAlwaysMarkNsfw(id: string | null, now: number): Promise<boolean>;
	folderExists(id: string, userId: string | null): Promise<boolean>;
	requireFolder(id: string, userId: string): Promise<void>;
	update(id: string, values: DriveFileChanges): Promise<void>;
	move(ids: string[], folderId: string | null, userId: string): Promise<void>;
	pack(id: string, now: number): Promise<Record<string, unknown>>;
	publish(userId: string, body: Record<string, unknown>): void;
	readOwner(id: string): Promise<{ username: string; host: string | null }>;
	audit(entry: Omit<ModerationLogEntry, 'occurredAtMs'>): void;
}
const updateInput = compileInput<DriveFileChanges & { fileId: string }>({ type: 'object', properties: {
	fileId: { type: 'string', format: 'misskey:id' }, name: { type: 'string' }, comment: { type: 'string', nullable: true, maxLength: 512 },
	isSensitive: { type: 'boolean' }, folderId: { type: 'string', format: 'misskey:id', nullable: true },
}, required: ['fileId'] });
const moveInput = compileInput<{ fileIds: string[]; folderId?: string | null }>({ type: 'object', properties: {
	fileIds: { type: 'array', uniqueItems: true, minItems: 1, maxItems: 100, items: { type: 'string', format: 'misskey:id' } },
	folderId: { type: 'string', format: 'misskey:id', nullable: true },
}, required: ['fileIds'] });

export function createDriveFileMutations(ports: DriveFileMutationPorts) {
	async function actor(access: AccessRequest, now: number) {
		const credential = requireCredential(access.credential);
		const facts = await ports.readActor(credential.userId, now);
		access.authorizeFacts(facts);
		return { id: credential.userId };
	}

	return {
		async update(access: AccessRequest, input: unknown, now: number) {
			const me = await actor(access, now);
			const ps = updateInput(input);
			const file = await ports.readFile(ps.fileId);
			if (!file) {
				throw new DriveFileError('NO_SUCH_FILE', 'e7778c7e-3af9-49cd-9690-6dbc3e6c972d', 'No such file.');
			}
			if (!await ports.isModerator(me.id, ports.now()) && file.userId !== me.id) {
				throw new DriveFileError('ACCESS_DENIED', '01a53b27-82fc-445b-a0c1-b558465a8ed2', 'Access denied.');
			}
			const alwaysMarkNsfw = await ports.readAlwaysMarkNsfw(file.userId, ports.now());
			if (ps.name != null && !validateFileName(ps.name)) {
				throw new DriveFileError('INVALID_FILE_NAME', '395e7156-f9f0-475e-af89-53c3c23080c2', 'Invalid file name.');
			}
			if (ps.isSensitive !== undefined && ps.isSensitive !== file.isSensitive && alwaysMarkNsfw && !ps.isSensitive) {
				throw new DriveFileError('RESTRICTED_BY_ROLE', '7f59dccb-f465-75ab-5cf4-3ce44e3282f7', 'This feature is restricted by your role.');
			}
			if (ps.folderId != null && !await ports.folderExists(ps.folderId, file.userId)) {
				throw new DriveFileError('NO_SUCH_FOLDER', 'ea8fb7a5-af77-4a08-b608-c0218176cd73', 'No such folder.');
			}
			const values: DriveFileChanges = {};
			for (const key of ['name', 'comment', 'isSensitive', 'folderId'] as const) {
				if (ps[key] !== undefined) {
					Object.assign(values, { [key]: ps[key] });
				}
			}
			await ports.update(file.id, values);
			const packed = await ports.pack(file.id, ports.now());
			if (file.userId) {
				ports.publish(file.userId, packed);
			}
			if (await ports.isModerator(me.id, ports.now()) && file.userId !== me.id && ps.isSensitive !== undefined && ps.isSensitive !== file.isSensitive) {
				const owner = file.userId ? await ports.readOwner(file.userId) : null;
				ports.audit({
					actorId: me.id,
					type: ps.isSensitive ? 'markSensitiveDriveFile' : 'unmarkSensitiveDriveFile',
					info: { fileId: file.id, fileUserId: file.userId, fileUserUsername: owner?.username ?? null, fileUserHost: owner?.host ?? null },
				});
			}
			return packed;
		},
		async moveBulk(access: AccessRequest, input: unknown, now: number) {
			const me = await actor(access, now);
			const ps = moveInput(input);
			const folderId = ps.folderId ?? null;
			if (folderId) {
				await ports.requireFolder(folderId, me.id);
			}
			await ports.move(ps.fileIds, folderId, me.id);
		},
	};
}
