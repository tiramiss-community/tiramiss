/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { AccessDenied, compileInput, requireCredential } from '../access/public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
export type ChannelOperation = 'create' | 'update' | 'show' | 'favorite' | 'unfavorite';
export interface ChannelFields {
	name: string;
	description: string | null;
	bannerId: string | null;
	color: string;
	isSensitive: boolean;
	allowRenoteToExternal: boolean;
	isArchived: boolean;
	pinnedNoteIds: string[];
}
export interface ChannelRow extends ChannelFields {
	id: string;
	userId: string | null;
	lastNotedAt: Date | null;
	usersCount: number;
	notesCount: number;
}
export interface ChannelMaterials {
	bannerUrl: string | null;
	viewer?: {
		isFollowing: boolean;
		isFavorited: boolean;
		isMuting: boolean;
	};
	pinnedNotes?: Record<string, unknown>[];
}
export interface ChannelPorts {
	readActor(
		id: string,
		now: number,
	): Promise<
		AccessFacts & {
			movedToUri: string | null;
			rateLimitFactor: number;
			canCreateChannel: boolean;
		}
	>;
	limit(id: string, factor: number): Promise<void>;
	find(id: string): Promise<ChannelRow | null>;
	ownsFile(id: string, userId: string): Promise<boolean>;
	insert(
		row: Pick<
			ChannelRow,
			'id' | 'userId' | 'name' | 'description' | 'bannerId' | 'isSensitive' | 'allowRenoteToExternal'
		> & {
			color?: string;
		},
	): Promise<ChannelRow>;
	update(id: string, change: Partial<ChannelFields>): Promise<void>;
	favorite(id: string, userId: string, channelId: string): Promise<void>;
	unfavorite(userId: string, channelId: string): Promise<void>;
	load(row: ChannelRow, viewerId: string | null, detailed: boolean, now: number): Promise<ChannelMaterials>;
	newId(): string;
	createdAtFromId(id: string): number;
}
export class ChannelError extends Error {
	constructor(
		readonly code: string,
		readonly id: string,
		message: string,
		readonly info?: object,
	) {
		super(message);
	}
}
const id = { type: 'string', format: 'misskey:id' };
const fields = {
	name: {
		type: 'string',
		minLength: 1,
		maxLength: 128,
	},
	description: {
		type: 'string',
		nullable: true,
		maxLength: 2048,
	},
	bannerId: { ...id, nullable: true },
	color: {
		type: 'string',
		minLength: 1,
		maxLength: 16,
	},
	isSensitive: { type: 'boolean', nullable: true },
	allowRenoteToExternal: { type: 'boolean', nullable: true },
};
type Input = Partial<Omit<ChannelFields, 'isArchived' | 'isSensitive' | 'allowRenoteToExternal'>> & {
	channelId: string;
	isArchived?: boolean | null;
	isSensitive?: boolean | null;
	allowRenoteToExternal?: boolean | null;
};
const validators = {
	create: compileInput<
		Input & {
			name: string;
		}
	>({
		type: 'object',
		properties: fields,
		required: ['name'],
	}),
	update: compileInput<Input>({
		type: 'object',
		properties: {
			...fields,
			channelId: id,
			isArchived: { type: 'boolean', nullable: true },
			pinnedNoteIds: { type: 'array', items: id },
		},
		required: ['channelId'],
	}),
	id: compileInput<Input>({
		type: 'object',
		properties: { channelId: id },
		required: ['channelId'],
	}),
};
const missingIds = {
	update: 'f9c5467f-d492-4c3c-9a8d-a70dacc86512',
	show: '6f6c314b-7486-4897-8966-c04a66a02923',
	favorite: '4938f5f3-6167-4c04-9149-6607b7542861',
	unfavorite: '353c68dd-131a-476c-aa99-88a345e83668',
};
export function renderChannel(
	row: ChannelRow,
	materials: ChannelMaterials,
	createdAtFromId: ChannelPorts['createdAtFromId'],
) {
	return {
		id: row.id,
		createdAt: new Date(createdAtFromId(row.id)).toISOString(),
		lastNotedAt: row.lastNotedAt?.toISOString() ?? null,
		name: row.name,
		description: row.description,
		userId: row.userId,
		bannerUrl: materials.bannerUrl,
		bannerId: row.bannerId,
		pinnedNoteIds: row.pinnedNoteIds,
		color: row.color,
		isArchived: row.isArchived,
		usersCount: row.usersCount,
		notesCount: row.notesCount,
		isSensitive: row.isSensitive,
		allowRenoteToExternal: row.allowRenoteToExternal,
		...(materials.viewer ? { ...materials.viewer, hasUnreadNote: false } : {}),
		...(materials.pinnedNotes ? { pinnedNotes: materials.pinnedNotes } : {}),
	};
}
export function createChannelManagement(ports: ChannelPorts) {
	return {
		async execute(operation: ChannelOperation, access: AccessRequest, input: unknown, now: number) {
			const userId = access.credential?.userId ?? null;
			let isModerator = () => false;
			if (operation !== 'show') {
				const credential = requireCredential(access.credential);
				const facts = await ports.readActor(credential.userId, now);
				if (operation === 'create') {
					await ports.limit(credential.userId, facts.rateLimitFactor);
				}
				if (facts.isSuspended) {
					throw new AccessDenied('YOUR_ACCOUNT_SUSPENDED');
				}
				if (operation !== 'update' && facts.movedToUri) {
					throw new ChannelError(
						'YOUR_ACCOUNT_MOVED',
						'56f20ec9-fd06-4fa5-841b-edd6d7d4fa31',
						'You have moved your account.',
					);
				}
				if (operation === 'create' && !facts.canCreateChannel) {
					throw new ChannelError(
						'ROLE_PERMISSION_DENIED',
						'7f86f06f-7e15-4057-8561-f4b6d4ac755a',
						'You are not assigned to a required role.',
					);
				}
				access.authorizeFacts(facts);
				isModerator = () => facts.isModerator;
			}
			const ps =
				operation === 'create'
					? validators.create(input)
					: operation === 'update'
						? validators.update(input)
						: validators.id(input);
			let row: ChannelRow;
			if (operation === 'create') {
				if (ps.bannerId != null && !(await ports.ownsFile(ps.bannerId, userId!))) {
					throw new ChannelError('NO_SUCH_FILE', 'cd1e9f3e-5a12-4ab4-96f6-5d0a2cc32050', 'No such file.');
				}
				row = await ports.insert({
					id: ports.newId(),
					userId,
					name: ps.name!,
					description: ps.description ?? null,
					bannerId: ps.bannerId ?? null,
					isSensitive: ps.isSensitive ?? false,
					allowRenoteToExternal: ps.allowRenoteToExternal ?? true,
					...(ps.color === undefined ? {} : { color: ps.color }),
				});
			} else {
				const found = await ports.find(ps.channelId);
				if (!found) {
					throw new ChannelError('NO_SUCH_CHANNEL', missingIds[operation], 'No such channel.');
				}
				row = found;
				if (operation === 'favorite') {
					await ports.favorite(ports.newId(), userId!, row.id);
					return;
				}
				if (operation === 'unfavorite') {
					await ports.unfavorite(userId!, row.id);
					return;
				}
				if (operation === 'update') {
					const moderator = isModerator();
					if (row.userId !== userId && !moderator) {
						throw new ChannelError(
							'ACCESS_DENIED',
							'1fb7cb09-d46a-4fdf-b8df-057788cce513',
							'You do not have edit privilege of the channel.',
						);
					}
					if (ps.bannerId != null && !(await ports.ownsFile(ps.bannerId, userId!))) {
						throw new ChannelError('NO_SUCH_FILE', 'e86c14a4-0da2-4032-8df3-e737a04c7f3b', 'No such file.');
					}
					const change: Partial<ChannelFields> = {};
					for (const key of ['name', 'description', 'pinnedNoteIds', 'color'] as const) {
						if (ps[key] !== undefined) {
							Object.assign(change, { [key]: ps[key] });
						}
					}
					for (const key of ['isArchived', 'isSensitive', 'allowRenoteToExternal'] as const) {
						if (typeof ps[key] === 'boolean') {
							Object.assign(change, { [key]: ps[key] });
						}
					}
					// The source only includes a truthy resolved banner in its update patch, including for explicit null.
					if (ps.bannerId != null) {
						change.bannerId = ps.bannerId;
					}
					await ports.update(row.id, change);
					const saved = await ports.find(row.id);
					if (!saved) {
						throw new Error('CHANNEL_DISAPPEARED_AFTER_UPDATE');
					}
					row = saved;
				}
			}
			return renderChannel(
				row,
				await ports.load(row, userId, operation === 'show', now),
				ports.createdAtFromId,
			);
		},
	};
}
