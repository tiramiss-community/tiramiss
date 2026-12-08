/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { vi } from 'vitest';
import type { RuntimeResources } from '../../src/composition/create-runtime.js';

export function createHttpAppFixture() {
	const events: string[] = [];
	const repository = { find: vi.fn(async () => [{ federation: 'all' }]), findOne: vi.fn(async () => null), findOneBy: vi.fn(async () => null), findOneByOrFail: vi.fn(async () => ({ federation: 'all' })), findBy: vi.fn(async () => []) };
	const resources = {
		userMuting: { limitGuest: vi.fn(async () => {}) },
		defaultRolePolicies: { updateDefaultPolicies: vi.fn() },
		meta: { fetch: async () => (await repository.find())[0] },
		outboundHttp: { send: vi.fn() },
		instanceAdministration: { updateInstance: vi.fn(), refreshMetadata: vi.fn() },
		dataSource: { manager: { getRepository: () => repository } },
		logger: { error: vi.fn() },
		roleMaterials: { get changes() {
			events.push('role'); return {};
		} },
		actorInstanceRegistration: { start: () => {
			throw new Error('unexpected actor instance mutation');
		} },
		userHashtags: { start: () => {
			throw new Error('unexpected actor mutation');
		} },
		notePostSave: { start: vi.fn() },
		noteCharts: { users: { update: vi.fn(), read: vi.fn(async () => ({ local: { total: [0] } })) }, read: vi.fn(async () => ({ local: { total: [0] } })) },
		notePostDelete: { get start() {
			events.push('note'); return vi.fn();
		} },
	} as unknown as RuntimeResources;
	return { resources, events, repository };
}

