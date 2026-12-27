/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { compileInput, requireCredential } from '../access/public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';
import type { ModerationLogEntry } from '../audit/public.js';
import type { PaginationInput } from '../shared/pagination.js';

export interface Ad {
	id: string;
	expiresAt: Date;
	startsAt: Date;
	dayOfWeek: number;
	isSensitive: boolean;
	url: string;
	imageUrl: string;
	priority: string;
	ratio: number;
	place: string;
	memo: string;
}
type Attributes = Omit<Ad, 'id' | 'expiresAt' | 'startsAt'> & { expiresAt: number; startsAt: number };
export interface AdListInput extends PaginationInput {
	limit: number;
	publishing: boolean | null;
}
export interface AdAdminPorts {
	readActor(userId: string, atMs: number): Promise<AccessFacts>;
	insert(row: Omit<Ad, 'isSensitive'> & { isSensitive?: boolean }): Promise<Ad>;
	find(id: string): Promise<Ad | null>;
	update(id: string, patch: Partial<Omit<Ad, 'id'>>): Promise<Ad>;
	delete(id: string): Promise<void>;
	list(input: AdListInput, atMs: number): Promise<Ad[]>;
	audit(entry: ModerationLogEntry): void;
	newId(atMs: number): string;
}
export class AdNotFound extends Error {
	constructor() {
		super('No such ad.');
		this.name = 'AdNotFound';
	}
}
const attributes = {
	url: { type: 'string', minLength: 1 }, memo: { type: 'string' }, place: { type: 'string' }, priority: { type: 'string' },
	ratio: { type: 'integer' }, expiresAt: { type: 'integer' }, startsAt: { type: 'integer' }, imageUrl: { type: 'string', minLength: 1 },
	dayOfWeek: { type: 'integer' }, isSensitive: { type: 'boolean' },
};
const createInput = compileInput<Attributes>({ type: 'object', properties: attributes, required: ['url', 'memo', 'place', 'priority', 'ratio', 'expiresAt', 'startsAt', 'imageUrl', 'dayOfWeek'] });
const updateInput = compileInput<{ id: string } & Partial<Attributes>>({ type: 'object', properties: { id: { type: 'string', format: 'misskey:id' }, ...attributes }, required: ['id'] });
const deleteInput = compileInput<{ id: string }>({ type: 'object', properties: { id: { type: 'string', format: 'misskey:id' } }, required: ['id'] });
const listInput = compileInput<AdListInput>({ type: 'object', properties: {
	limit: { type: 'integer', minimum: 1, maximum: 100, default: 10 },
	sinceId: { type: 'string', format: 'misskey:id' }, untilId: { type: 'string', format: 'misskey:id' },
	sinceDate: { type: 'integer' }, untilDate: { type: 'integer' }, publishing: { type: 'boolean', default: null, nullable: true },
}, required: [] });

function render(row: Ad) {
	return { ...row, expiresAt: row.expiresAt.toISOString(), startsAt: row.startsAt.toISOString() };
}

export function createAdAdmin(ports: AdAdminPorts) {
	async function authorize(access: AccessRequest, atMs: number) {
		const actor = requireCredential(access.credential);
		return access.authorizeFacts(await ports.readActor(actor.userId, atMs)).userId;
	}

	async function find(id: string) {
		const row = await ports.find(id);
		if (!row) {
			throw new AdNotFound();
		}
		return row;
	}

	return {
		async create(access: AccessRequest, input: unknown, atMs: number) {
			const actorId = await authorize(access, atMs);
			const params = createInput(input);
			const row = await ports.insert({
				id: ports.newId(atMs), expiresAt: new Date(params.expiresAt), startsAt: new Date(params.startsAt),
				dayOfWeek: params.dayOfWeek, isSensitive: params.isSensitive, url: params.url, imageUrl: params.imageUrl,
				priority: params.priority, ratio: params.ratio, place: params.place, memo: params.memo,
			});
			ports.audit({ actorId, type: 'createAd', occurredAtMs: atMs, info: { adId: row.id, ad: row } });
			return render(row);
		},
		async update(access: AccessRequest, input: unknown, atMs: number) {
			const actorId = await authorize(access, atMs);
			const params = updateInput(input);
			const before = await find(params.id);
			const patch: Partial<Omit<Ad, 'id'>> = {};
			for (const key of Object.keys(attributes) as (keyof Attributes)[]) {
				if (key === 'expiresAt' || key === 'startsAt') {
					// Pinned endpoint treats epoch zero as omitted, including a timestamp-only no-op.
					if (params[key]) {
						patch[key] = new Date(params[key]);
					}
				} else if (Object.hasOwn(params, key)) {
					Object.assign(patch, { [key]: params[key] });
				}
			}
			const after = await ports.update(before.id, patch);
			ports.audit({ actorId, type: 'updateAd', occurredAtMs: atMs, info: { adId: before.id, before, after } });
		},
		async delete(access: AccessRequest, input: unknown, atMs: number) {
			const actorId = await authorize(access, atMs);
			const row = await find(deleteInput(input).id);
			await ports.delete(row.id);
			ports.audit({ actorId, type: 'deleteAd', occurredAtMs: atMs, info: { adId: row.id, ad: row } });
		},
		async list(access: AccessRequest, input: unknown, atMs: number) {
			await authorize(access, atMs);
			return (await ports.list(listInput(input), atMs)).map(render);
		},
	};
}
