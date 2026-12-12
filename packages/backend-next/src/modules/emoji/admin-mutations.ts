/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { compileInput } from '../access/public.js';
import { authorizeEmojiAdmin, packDetailedEmoji } from './admin.js';
import type { AccessRequest } from '../access/public.js';
import type { ModerationLogEntry } from '../audit/public.js';
import type { AdminEmoji, EmojiAdminPorts } from './admin.js';

type EmojiAttributes = Pick<AdminEmoji, 'category' | 'aliases' | 'license' | 'isSensitive' | 'localOnly' | 'roleIdsThatCanBeUsedThisEmojiAsReaction'>;
type EmojiImage = Pick<AdminEmoji, 'originalUrl' | 'publicUrl' | 'type'>;
type DriveImage = { url: string; webpublicUrl: string | null; type: string; webpublicType: string | null };
type AddInput = Partial<EmojiAttributes> & { name: string; fileId: string };
type UpdateInput = Partial<EmojiAttributes> & { id?: string; name?: string; fileId?: string };
type EmojiChange = Partial<EmojiAttributes & EmojiImage> & { name?: string; updatedAt: Date };
type BulkEmojiChange = Partial<Pick<EmojiAttributes, 'aliases' | 'category' | 'license'>> & { updatedAt: Date };
type DetailedEmoji = ReturnType<typeof packDetailedEmoji>;
type EmojiEvent = ['emojiAdded', { emoji: DetailedEmoji }] | ['emojiUpdated' | 'emojiDeleted', { emojis: DetailedEmoji[] }];

const id = { type: 'string', format: 'misskey:id' };
const ids = { type: 'array', items: id };
const name = { type: 'string', pattern: '^[a-zA-Z0-9_]+$' };
const nullableText = { type: 'string', nullable: true };
const textArray = { type: 'array', items: { type: 'string' } };
const attrs = {
	category: nullableText,
	aliases: textArray,
	license: nullableText,
	isSensitive: { type: 'boolean' },
	localOnly: { type: 'boolean' },
	roleIdsThatCanBeUsedThisEmojiAsReaction: textArray,
};

const addInput = compileInput<AddInput>({
	type: 'object', properties: { name, fileId: id, ...attrs }, required: ['name', 'fileId'],
});
const updateInput = compileInput<UpdateInput>({ allOf: [
	{ anyOf: [
		{ type: 'object', properties: { id }, required: ['id'] },
		{ type: 'object', properties: { name }, required: ['name'] },
	] },
	{ type: 'object', properties: { fileId: id, ...attrs } },
] });
const deleteInput = compileInput<{ id: string }>({ type: 'object', properties: { id }, required: ['id'] });
const deleteBulkInput = compileInput<{ ids: string[] }>({ type: 'object', properties: { ids }, required: ['ids'] });
const aliasesBulkInput = compileInput<{ ids: string[]; aliases: string[] }>({
	type: 'object', properties: { ids, aliases: textArray }, required: ['ids', 'aliases'],
});
const categoryBulkInput = compileInput<{ ids: string[]; category?: string | null }>({
	type: 'object', properties: { ids, category: nullableText }, required: ['ids'],
});
const licenseBulkInput = compileInput<{ ids: string[]; license?: string | null }>({
	type: 'object', properties: { ids, license: nullableText }, required: ['ids'],
});
const imageTypes = new Set(['image/png', 'image/gif', 'image/jpeg', 'image/webp', 'image/avif', 'image/apng', 'image/bmp', 'image/tiff', 'image/x-icon']);

export type EmojiMutationErrorCode = 'NO_SUCH_FILE' | 'UNSUPPORTED_FILE_TYPE' | 'DUPLICATE_NAME' | 'NO_SUCH_EMOJI' | 'SAME_NAME_EMOJI_EXISTS';

export class EmojiMutationError extends Error {
	constructor(readonly code: EmojiMutationErrorCode) {
		super(code);
	}
}

export interface EmojiMutationStore {
	findDriveFile(id: string): Promise<DriveImage | null>;
	findLocal(name: string): Promise<AdminEmoji | null>;
	hasLocalName(name: string): Promise<boolean>;
	find(id: string): Promise<AdminEmoji | null>;
	require(id: string): Promise<AdminEmoji>;
	findMany(ids: string[]): Promise<AdminEmoji[]>;
	insert(row: AdminEmoji): Promise<AdminEmoji>;
	update(id: string, patch: EmojiChange): Promise<void>;
	updateMany(ids: string[], patch: BulkEmojiChange): Promise<void>;
	remove(id: string): Promise<void>;
}

interface EmojiMutationPorts extends EmojiMutationStore {
	readActor: EmojiAdminPorts['readActor'];
	now(): number;
	newId(atMs: number): string;
	refreshLocal(): void;
	publish(...event: EmojiEvent): void;
	audit(entry: ModerationLogEntry): void;
}

function imageFromDrive(file: DriveImage): EmojiImage {
	return { originalUrl: file.url, publicUrl: file.webpublicUrl ?? file.url, type: file.webpublicType ?? file.type };
}

export function createEmojiMutations(ports: EmojiMutationPorts) {
	async function driveFile(id: string): Promise<DriveImage> {
		const file = await ports.findDriveFile(id);
		if (file === null) {
			throw new EmojiMutationError('NO_SUCH_FILE');
		}
		return file;
	}

	function auditDelete(actorId: string, emoji: AdminEmoji) {
		ports.audit({ actorId, type: 'deleteCustomEmoji', info: { emojiId: emoji.id, emoji }, occurredAtMs: ports.now() });
	}

	async function publishBulkUpdate(ids: string[]) {
		ports.refreshLocal();
		// Re-read the requested IDs so the event keeps their order and duplicates.
		// A missing row fails packing after the writes and refresh, as in upstream.
		const emojis = await Promise.all(ids.map(id => ports.require(id)));
		ports.publish('emojiUpdated', { emojis: emojis.map(packDetailedEmoji) });
	}

	async function changeAliases(ids: string[], transform: (aliases: string[]) => string[]) {
		const emojis = await ports.findMany(ids);
		for (const emoji of emojis) {
			await ports.update(emoji.id, { updatedAt: new Date(ports.now()), aliases: transform(emoji.aliases) });
		}
		await publishBulkUpdate(ids);
	}

	return {
		async add(access: AccessRequest, raw: unknown) {
			const actorId = await authorizeEmojiAdmin(access, ports.now(), ports.readActor);
			const input = addInput(raw);
			const file = await driveFile(input.fileId);
			if (await ports.hasLocalName(input.name)) {
				throw new EmojiMutationError('DUPLICATE_NAME');
			}
			if (!imageTypes.has(file.type)) {
				throw new EmojiMutationError('UNSUPPORTED_FILE_TYPE');
			}

			const now = ports.now();
			const emoji = await ports.insert({
				id: ports.newId(now), updatedAt: new Date(now), name: input.name, host: null, uri: null,
				category: input.category ?? null, aliases: input.aliases ?? [], license: input.license ?? null,
				isSensitive: input.isSensitive ?? false, localOnly: input.localOnly ?? false,
				roleIdsThatCanBeUsedThisEmojiAsReaction: input.roleIdsThatCanBeUsedThisEmojiAsReaction ?? [],
				...imageFromDrive(file),
			});
			ports.refreshLocal();
			ports.publish('emojiAdded', { emoji: packDetailedEmoji(await ports.require(emoji.id)) });
			ports.audit({ actorId, type: 'addCustomEmoji', info: { emojiId: emoji.id, emoji }, occurredAtMs: ports.now() });
			return packDetailedEmoji(emoji);
		},

		async update(access: AccessRequest, raw: unknown) {
			const actorId = await authorizeEmojiAdmin(access, ports.now(), ports.readActor);
			const input = updateInput(raw);
			const image = input.fileId ? imageFromDrive(await driveFile(input.fileId)) : undefined;
			const before = input.id ? await ports.find(input.id) : await ports.findLocal(input.name!);
			if (before === null) {
				throw new EmojiMutationError('NO_SUCH_EMOJI');
			}
			const renamed = input.id && input.name && input.name !== before.name;
			if (renamed && await ports.hasLocalName(input.name!)) {
				throw new EmojiMutationError('SAME_NAME_EMOJI_EXISTS');
			}

			await ports.update(before.id, {
				updatedAt: new Date(ports.now()), name: input.name, category: input.category,
				aliases: input.aliases, license: input.license, isSensitive: input.isSensitive, localOnly: input.localOnly,
				roleIdsThatCanBeUsedThisEmojiAsReaction: input.roleIdsThatCanBeUsedThisEmojiAsReaction,
				...image,
			});
			ports.refreshLocal();

			const packed = packDetailedEmoji(await ports.require(before.id));
			if (renamed) {
				ports.publish('emojiDeleted', { emojis: [packDetailedEmoji(before)] });
				ports.publish('emojiAdded', { emoji: packed });
			} else {
				ports.publish('emojiUpdated', { emojis: [packed] });
			}

			const after = await ports.require(before.id);
			ports.audit({ actorId, type: 'updateCustomEmoji', info: { emojiId: before.id, before, after }, occurredAtMs: ports.now() });
		},

		async delete(access: AccessRequest, raw: unknown) {
			const actorId = await authorizeEmojiAdmin(access, ports.now(), ports.readActor);
			const { id } = deleteInput(raw);
			const emoji = await ports.require(id);
			await ports.remove(id);
			ports.refreshLocal();
			ports.publish('emojiDeleted', { emojis: [packDetailedEmoji(emoji)] });
			auditDelete(actorId, emoji);
		},

		async 'delete-bulk'(access: AccessRequest, raw: unknown) {
			const actorId = await authorizeEmojiAdmin(access, ports.now(), ports.readActor);
			const { ids } = deleteBulkInput(raw);
			const emojis = await ports.findMany(ids);
			for (const emoji of emojis) {
				await ports.remove(emoji.id);
				auditDelete(actorId, emoji);
			}

			ports.refreshLocal();
			ports.publish('emojiDeleted', { emojis: emojis.map(packDetailedEmoji) });
		},

		async 'add-aliases-bulk'(access: AccessRequest, raw: unknown) {
			await authorizeEmojiAdmin(access, ports.now(), ports.readActor);
			const { ids, aliases } = aliasesBulkInput(raw);
			await changeAliases(ids, current => [...new Set(current.concat(aliases))]);
		},

		async 'remove-aliases-bulk'(access: AccessRequest, raw: unknown) {
			await authorizeEmojiAdmin(access, ports.now(), ports.readActor);
			const { ids, aliases } = aliasesBulkInput(raw);
			const removed = new Set(aliases);
			await changeAliases(ids, current => current.filter(alias => !removed.has(alias)));
		},

		async 'set-aliases-bulk'(access: AccessRequest, raw: unknown) {
			await authorizeEmojiAdmin(access, ports.now(), ports.readActor);
			const { ids, aliases } = aliasesBulkInput(raw);
			await ports.updateMany(ids, { updatedAt: new Date(ports.now()), aliases });
			await publishBulkUpdate(ids);
		},

		async 'set-category-bulk'(access: AccessRequest, raw: unknown) {
			await authorizeEmojiAdmin(access, ports.now(), ports.readActor);
			const { ids, category } = categoryBulkInput(raw);
			await ports.updateMany(ids, { updatedAt: new Date(ports.now()), category: category ?? null });
			await publishBulkUpdate(ids);
		},

		async 'set-license-bulk'(access: AccessRequest, raw: unknown) {
			await authorizeEmojiAdmin(access, ports.now(), ports.readActor);
			const { ids, license } = licenseBulkInput(raw);
			await ports.updateMany(ids, { updatedAt: new Date(ports.now()), license: license ?? null });
			await publishBulkUpdate(ids);
		},
	};
}
