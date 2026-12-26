/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { AccessDenied, compileInput, requireCredential } from '../access/public.js';
import { renderChannel } from '../channel/public.js';
import { ChannelMuteError } from './public.js';
import type { AccessRequest } from '../access/public.js';
import type { ChannelRow, ChannelMaterials } from '../channel/public.js';
import type { ChannelMutePorts } from './public.js';

const validate = compileInput<object>({ type: 'object', properties: {}, required: [] });

export function createMutedChannelList(ports: {
	readActor: ChannelMutePorts['readActor'];
	list(userId: string, now: number): Promise<ChannelRow[]>;
	load(rows: ChannelRow[], userId: string): Promise<Map<string, ChannelMaterials>>;
	createdAtFromId(id: string): number;
}) {
	return async (access: AccessRequest, input: unknown, now: () => number) => {
		const actor = requireCredential(access.credential);
		const facts = await ports.readActor(actor.userId);
		if (facts.isSuspended) {
			throw new AccessDenied('YOUR_ACCOUNT_SUSPENDED');
		}
		if (facts.movedToUri) {
			throw new ChannelMuteError('YOUR_ACCOUNT_MOVED', '56f20ec9-fd06-4fa5-841b-edd6d7d4fa31', 'You have moved your account.');
		}
		access.authorizeFacts(facts);
		validate(input);
		const rows = await ports.list(actor.userId, now());
		rows.sort((a, b) => a.id.localeCompare(b.id));
		const materials = await ports.load(rows, actor.userId);
		return rows.map(row => {
			const material = materials.get(row.id);
			if (!material) {
				throw new Error(`Missing Channel list materials: ${row.id}`);
			}
			return renderChannel(row, material, ports.createdAtFromId);
		});
	};
}
