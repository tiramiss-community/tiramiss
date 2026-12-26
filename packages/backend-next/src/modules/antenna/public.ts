/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { AccessDenied, compileInput, requireCredential } from '../access/public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';

export interface AntennaSettings {
	name: string;
	src: 'home' | 'all' | 'users' | 'list' | 'users_blacklist';
	userListId: string | null;
	keywords: string[][];
	excludeKeywords: string[][];
	users: string[];
	caseSensitive: boolean;
	localOnly: boolean;
	excludeBots: boolean;
	withReplies: boolean;
	withFile: boolean;
	excludeNotesInSensitiveChannel: boolean;
}
export interface AntennaRow extends AntennaSettings {
	id: string;
	userId: string;
	lastUsedAt: Date;
	isActive: boolean;
}
export type AntennaOperation = 'create' | 'update' | 'delete' | 'show' | 'list';
export interface AntennaPorts {
	readActor(id: string): Promise<AccessFacts & { movedToUri: string | null }>;
	readLimit(id: string): Promise<number>;
	count(userId: string): Promise<number>;
	find(id: string, userId?: string): Promise<AntennaRow | null>;
	list(userId: string): Promise<AntennaRow[]>;
	listOwned(id: string, userId: string): Promise<boolean>;
	insert(row: Omit<AntennaRow, 'isActive' | 'localOnly' | 'excludeBots' | 'excludeNotesInSensitiveChannel'> & Partial<Pick<AntennaRow, 'localOnly' | 'excludeBots' | 'excludeNotesInSensitiveChannel'>>): Promise<AntennaRow>;
	update(id: string, change: Partial<AntennaSettings> & { isActive: true; lastUsedAt: Date }): Promise<void>;
	delete(id: string): Promise<void>;
	publish(type: 'antennaCreated' | 'antennaUpdated' | 'antennaDeleted', row: AntennaRow): void;
	newId(now: number): string;
	now(): number;
	createdAtFromId(id: string): number;
}
export class AntennaError extends Error {
	constructor(readonly code: string, readonly id: string, message: string) {
		super(message);
	}
}
const id = { type: 'string', format: 'misskey:id' };
const strings = { type: 'array', items: { type: 'string' } };
const properties = {
	name: { type: 'string', minLength: 1, maxLength: 100 },
	src: { type: 'string', enum: ['home', 'all', 'users', 'list', 'users_blacklist'] },
	userListId: { ...id, nullable: true },
	keywords: { type: 'array', items: strings }, excludeKeywords: { type: 'array', items: strings }, users: strings,
	...Object.fromEntries(['caseSensitive', 'localOnly', 'excludeBots', 'withReplies', 'withFile', 'excludeNotesInSensitiveChannel'].map(key => [key, { type: 'boolean' }])),
};
const createInput = compileInput<Omit<AntennaSettings, 'userListId' | 'localOnly' | 'excludeBots' | 'excludeNotesInSensitiveChannel'> & Partial<AntennaSettings>>({
	type: 'object', properties, required: ['name', 'src', 'keywords', 'excludeKeywords', 'users', 'caseSensitive', 'withReplies', 'withFile'],
});
const updateInput = compileInput<Partial<AntennaSettings> & { antennaId: string }>({ type: 'object', properties: { ...properties, antennaId: id }, required: ['antennaId'] });
const referenceInput = compileInput<{ antennaId: string }>({ type: 'object', properties: { antennaId: id }, required: ['antennaId'] });
const listInput = compileInput<Record<string, unknown>>({ type: 'object', properties: {}, required: [] });

function settingsFrom(input: Partial<AntennaSettings>): Partial<AntennaSettings> {
	return Object.fromEntries(Object.keys(properties).filter(key => input[key as keyof AntennaSettings] !== undefined).map(key => [key, input[key as keyof AntennaSettings]]));
}

const emptyKeywords = (keywords: string[][], excluded: string[][]) => keywords.flat().every(word => word === '') && excluded.flat().every(word => word === '');

export function renderAntenna(row: AntennaRow, createdAtFromId: AntennaPorts['createdAtFromId']) {
	const { id: antennaId, name, keywords, excludeKeywords, src, userListId, users, caseSensitive, localOnly, excludeBots, withReplies, withFile, excludeNotesInSensitiveChannel, isActive } = row;
	return { id: antennaId, createdAt: new Date(createdAtFromId(antennaId)).toISOString(), name, keywords, excludeKeywords, src, userListId, users, caseSensitive, localOnly, excludeBots, withReplies, withFile, excludeNotesInSensitiveChannel, isActive, hasUnreadNote: false, notify: false };
}

export function createAntennaManagement(ports: AntennaPorts) {
	const pack = (row: AntennaRow) => renderAntenna(row, ports.createdAtFromId);
	return {
		async execute(operation: AntennaOperation, access: AccessRequest, raw: unknown) {
			const actor = requireCredential(access.credential);
			const facts = await ports.readActor(actor.userId);
			if (facts.isSuspended) {
				throw new AccessDenied('YOUR_ACCOUNT_SUSPENDED');
			}
			if ((operation === 'create' || operation === 'update') && facts.movedToUri) {
				throw new AntennaError('YOUR_ACCOUNT_MOVED', '56f20ec9-fd06-4fa5-841b-edd6d7d4fa31', 'You have moved your account.');
			}
			access.authorizeFacts(facts);
			if (operation === 'list') {
				listInput(raw);
				return (await ports.list(actor.userId)).map(pack);
			}
			if (operation === 'create') {
				const ps = createInput(raw);
				if (emptyKeywords(ps.keywords, ps.excludeKeywords)) {
					throw new AntennaError('EMPTY_KEYWORD', '53ee222e-1ddd-4f9a-92e5-9fb82ddb463a', 'Either keywords or excludeKeywords is required.');
				}
				if (await ports.count(actor.userId) >= await ports.readLimit(actor.userId)) {
					throw new AntennaError('TOO_MANY_ANTENNAS', 'faf47050-e8b5-438c-913c-db2b1576fde4', 'You cannot create antenna any more.');
				}
				let userListId: string | null = null;
				if (ps.src === 'list' && ps.userListId) {
					if (!await ports.listOwned(ps.userListId, actor.userId)) {
						throw new AntennaError('NO_SUCH_USER_LIST', '95063e93-a283-4b8b-9aa5-bcdb8df69a7f', 'No such user list.');
					}
					userListId = ps.userListId;
				}
				const now = ports.now();
				const row = await ports.insert({ ...settingsFrom(ps), name: ps.name, src: ps.src, keywords: ps.keywords, excludeKeywords: ps.excludeKeywords, users: ps.users, caseSensitive: ps.caseSensitive, withReplies: ps.withReplies, withFile: ps.withFile, id: ports.newId(now), userId: actor.userId, userListId, lastUsedAt: new Date(now) });
				ports.publish('antennaCreated', row);
				return pack(row);
			}
			const ps: Partial<AntennaSettings> & { antennaId: string } = operation === 'update' ? updateInput(raw) : referenceInput(raw);
			if (operation === 'update' && ps.keywords && ps.excludeKeywords && emptyKeywords(ps.keywords, ps.excludeKeywords)) {
				throw new AntennaError('EMPTY_KEYWORD', '721aaff6-4e1b-4d88-8de6-877fae9f68c4', 'Either keywords or excludeKeywords is required.');
			}
			const row = await ports.find(ps.antennaId, actor.userId);
			if (!row) {
				const errorId = { show: 'c06569fb-b025-4f23-b22d-1fcd20d2816b', update: '10c673ac-8852-48eb-aa1f-f5b67f069290', delete: 'b34dcf9d-348f-44bb-99d0-6c9314cfe2df' }[operation];
				throw new AntennaError('NO_SUCH_ANTENNA', errorId, 'No such antenna.');
			}
			if (operation === 'show') {
				return pack(row);
			}
			if (operation === 'delete') {
				await ports.delete(row.id);
				ports.publish('antennaDeleted', row);
				return;
			}
			const change = ps as Partial<AntennaSettings> & { antennaId: string };
			let userListId: string | null = null;
			if ((change.src === 'list' || row.src === 'list') && change.userListId) {
				if (!await ports.listOwned(change.userListId, actor.userId)) {
					throw new AntennaError('NO_SUCH_USER_LIST', '1c6b35c9-943e-48c2-81e4-2844989407f7', 'No such user list.');
				}
				userListId = change.userListId;
			}
			const settings = settingsFrom(change);
			await ports.update(row.id, { ...settings, ...(change.userListId === undefined ? {} : { userListId }), isActive: true, lastUsedAt: new Date(ports.now()) });
			const updated = await ports.find(row.id);
			if (!updated) {
				throw Error('Antenna disappeared after update');
			}
			ports.publish('antennaUpdated', updated);
			return pack(updated);
		},
	};
}
