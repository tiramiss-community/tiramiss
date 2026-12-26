/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { AccessDenied, compileInput, requireCredential } from '../access/public.js';
import { planPagination } from '../shared/pagination.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
import type { AuthorFacts } from '../note/public.js';
import type { RolePolicies } from '../role/public.js';
import type { PaginationInput, PaginationPlan } from '../shared/pagination.js';
import type { ModerationLogEntry } from '../audit/public.js';

export interface ChatRoom {
	id: string;
	name: string;
	description: string;
	ownerId: string;
}

interface RoomPatch {
	name?: string;
	description?: string;
}

interface ViewerState {
	isMuted: boolean;
	invitationExists: boolean;
	isMember: boolean;
}

interface ChatActor extends AccessFacts {
	chatAvailability: RolePolicies['chatAvailability'];
	rateLimitFactor: number;
}

type RoomOwner = AuthorFacts['view'];

export interface ChatRoomPorts {
	readActor(id: string, now: number): Promise<ChatActor>;
	readMoved(id: string): Promise<boolean>;
	limitCreate(actorId: string, factor: number): Promise<void>;
	find(id: string, ownerId?: string): Promise<ChatRoom | null>;
	findForDelete(id: string): Promise<(ChatRoom & { isArchived: boolean; owner: { id: string; username: string; host: string | null } | null }) | null>;
	insert(room: ChatRoom): Promise<void>;
	update(id: string, ownerId: string, change: RoomPatch): Promise<ChatRoom | null>;
	delete(id: string): Promise<void>;
	list(ownerId: string, limit: number, page: PaginationPlan): Promise<ChatRoom[]>;
	readViewerState(roomId: string, viewerId: string): Promise<ViewerState>;
	readMemberIds(roomId: string): Promise<string[]>;
	readOwners(ids: readonly string[], viewerId: string | null, now: number): Promise<Map<string, RoomOwner>>;
	clearUnread(roomId: string, userIds: readonly string[]): Promise<void>;
	audit(entry: ModerationLogEntry): void;
	now(): number;
	newId(now: number): string;
	createdAtFromId(id: string): number;
}

export class ChatRoomNotFound extends Error {}
export class ChatCreatorMoved extends Error {}

const fields = {
	name: { type: 'string', maxLength: 256 },
	description: { type: 'string', maxLength: 1024 },
};
const roomId = { type: 'string', format: 'misskey:id' };
const parseCreate = compileInput<RoomPatch & { name: string }>({
	type: 'object', properties: fields, required: ['name'],
});
const parseUpdate = compileInput<RoomPatch & { roomId: string }>({
	type: 'object', properties: { roomId, ...fields }, required: ['roomId'],
});
const parseRoomId = compileInput<{ roomId: string }>({
	type: 'object', properties: { roomId }, required: ['roomId'],
});
const parseOwned = compileInput<PaginationInput & { limit: number }>({
	type: 'object',
	properties: {
		limit: { type: 'integer', minimum: 1, maximum: 100, default: 30 },
		sinceId: roomId,
		untilId: roomId,
		sinceDate: { type: 'integer' },
		untilDate: { type: 'integer' },
	},
});

const ownerState: ViewerState = { isMuted: false, invitationExists: false, isMember: false };

function checkAvailability(actor: ChatActor, permission: 'read' | 'write') {
	if (actor.chatAvailability === 'unavailable' || (permission === 'write' && actor.chatAvailability === 'readonly')) {
		throw new Error('ROLE_PERMISSION_DENIED');
	}
}

export function createChatRooms(ports: ChatRoomPorts) {
	async function readActor(access: AccessRequest, now: number) {
		const id = requireCredential(access.credential).userId;
		return { id, facts: await ports.readActor(id, now) };
	}

	function render(room: ChatRoom, owners: ReadonlyMap<string, RoomOwner>, state: ViewerState) {
		const owner = owners.get(room.ownerId);
		if (owner === undefined) {
			throw new Error('Missing chat room owner');
		}
		return {
			id: room.id,
			createdAt: new Date(ports.createdAtFromId(room.id)).toISOString(),
			name: room.name,
			description: room.description,
			ownerId: room.ownerId,
			owner,
			isMuted: state.isMuted,
			invitationExists: state.invitationExists,
		};
	}

	return {
		async create(access: AccessRequest, input: unknown, now: number) {
			const actor = await readActor(access, now);
			await ports.limitCreate(actor.id, actor.facts.rateLimitFactor);
			if (actor.facts.isSuspended) {
				throw new AccessDenied('YOUR_ACCOUNT_SUSPENDED');
			}
			if (await ports.readMoved(actor.id)) {
				throw new ChatCreatorMoved();
			}
			access.authorizeFacts(actor.facts);
			const { name, description = '' } = parseCreate(input);
			checkAvailability(actor.facts, 'write');

			const room = { id: ports.newId(ports.now()), ownerId: actor.id, name, description };
			await ports.insert(room);
			return render(room, await ports.readOwners([room.ownerId], null, now), ownerState);
		},

		async update(access: AccessRequest, input: unknown, now: number) {
			const actor = await readActor(access, now);
			access.authorizeFacts(actor.facts);
			const { roomId, name, description } = parseUpdate(input);
			checkAvailability(actor.facts, 'write');

			const room = await ports.find(roomId, actor.id);
			if (room === null) {
				throw new ChatRoomNotFound();
			}
			const updated = await ports.update(room.id, actor.id, { name, description });
			if (updated === null) {
				throw new ChatRoomNotFound();
			}
			return render(updated, await ports.readOwners([actor.id], actor.id, now), ownerState);
		},

		async delete(access: AccessRequest, input: unknown, now: number) {
			const actor = await readActor(access, now);
			access.authorizeFacts(actor.facts);
			const { roomId } = parseRoomId(input);
			checkAvailability(actor.facts, 'write');

			const room = await ports.findForDelete(roomId);
			if (room === null || (room.ownerId !== actor.id && !actor.facts.isModerator)) {
				throw new ChatRoomNotFound();
			}
			const memberIds = await ports.readMemberIds(roomId);
			await ports.clearUnread(roomId, [...memberIds, room.ownerId]);
			await ports.delete(roomId);
			if (actor.facts.isModerator) {
				ports.audit({ actorId: actor.id, type: 'deleteChatRoom', info: { roomId, room }, occurredAtMs: ports.now() });
			}
		},

		async show(access: AccessRequest, input: unknown, now: number) {
			const actor = await readActor(access, now);
			access.authorizeFacts(actor.facts);
			const { roomId } = parseRoomId(input);
			checkAvailability(actor.facts, 'read');

			const room = await ports.find(roomId);
			if (room === null) {
				throw new ChatRoomNotFound();
			}
			const isOwner = room.ownerId === actor.id;
			const state = isOwner ? ownerState : await ports.readViewerState(roomId, actor.id);
			if (!isOwner && !state.isMember && !state.invitationExists && !actor.facts.isModerator) {
				throw new ChatRoomNotFound();
			}
			return render(room, await ports.readOwners([room.ownerId], actor.id, now), state);
		},

		async owned(access: AccessRequest, input: unknown, now: number) {
			const actor = await readActor(access, now);
			access.authorizeFacts(actor.facts);
			const params = parseOwned(input);
			const untilId = params.untilId ?? (params.untilDate ? ports.newId(params.untilDate) : undefined);
			const sinceId = params.sinceId ?? (params.sinceDate ? ports.newId(params.sinceDate) : undefined);
			const page = planPagination({ sinceId, untilId }, ports.newId);
			checkAvailability(actor.facts, 'read');

			const rooms = await ports.list(actor.id, params.limit, page);
			if (rooms.length === 0) {
				return [];
			}
			const owners = await ports.readOwners([actor.id], actor.id, now);
			return rooms.map(room => render(room, owners, ownerState));
		},
	};
}
