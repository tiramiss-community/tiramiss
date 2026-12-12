/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createEmojiAdmin, EmojiPolicyDenied } from '../modules/emoji/admin.js';
import { createEmojiMutations, EmojiMutationError } from '../modules/emoji/admin-mutations.js';
import { evaluatePolicies, roleAccessFacts, selectApplicableRoles } from '../modules/role/public.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createEmojiAdminReader } from '../platform/database/admin-emojis.js';
import { createEmojiMutationStore } from '../platform/database/admin-emoji-mutations.js';
import { appendModerationLog } from '../platform/database/moderation-log.js';
import { readRoleAuthorizationFacts } from '../platform/database/role-authorization-facts.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';
import type { ApiErrorBody } from '../http/api-error.js';
import type { EmojiMutationErrorCode } from '../modules/emoji/admin-mutations.js';
import type { AccessRequest } from '../modules/access/public.js';

const mutationOperations = [
	'add', 'update', 'delete', 'delete-bulk', 'add-aliases-bulk', 'remove-aliases-bulk', 'set-aliases-bulk', 'set-category-bulk', 'set-license-bulk',
] as const satisfies (keyof ReturnType<typeof createEmojiMutations>)[];
type EmojiMutation = typeof mutationOperations[number];
type MutationErrorDetails = Partial<Record<EmojiMutationErrorCode, Omit<ApiErrorBody, 'code'>>>;
const mutationErrors: Partial<Record<EmojiMutation, MutationErrorDetails>> = {
	add: {
		NO_SUCH_FILE: { message: 'No such file.', id: 'fc46b5a4-6b92-4c33-ac66-b806659bb5cf' },
		UNSUPPORTED_FILE_TYPE: { message: 'Unsupported file type.', id: 'f7599d96-8750-af68-1633-9575d625c1a7' },
		DUPLICATE_NAME: { message: 'Duplicate name.', id: 'f7a3462c-4e6e-4069-8421-b9bd4f4c3975' },
	},
	update: {
		NO_SUCH_EMOJI: { message: 'No such emoji.', id: '684dec9d-a8c2-4364-9aa8-456c49cb1dc8' },
		NO_SUCH_FILE: { message: 'No such file.', id: '14fb9fd9-0731-4e2f-aeb9-f09e4740333d' },
		SAME_NAME_EMOJI_EXISTS: { message: 'Emoji that have same name already exists.', id: '7180fe9d-1ee3-bff9-647d-fe9896d2ffb8' },
	},
};

function policyError(error: unknown): ApiErrorBody | undefined {
	return error instanceof EmojiPolicyDenied ? {
		message: error.message, code: 'ROLE_PERMISSION_DENIED', kind: 'permission', id: '7f86f06f-7e15-4057-8561-f4b6d4ac755a',
	} : undefined;
}

export function createAdminEmojisHttp(resources: Pick<RuntimeResources, 'dataSource' | 'logger' | 'actorEmojis' | 'postingStream'>, config: Pick<RuntimeConfig, 'id'>) {
	const { manager } = resources.dataSource;
	const ids = createIdCodec(config.id);
	const pending = new Set<Promise<void>>();

	async function readActor(userId: string, atMs: number) {
		const facts = await readRoleAuthorizationFacts(manager, userId, ids.createdAtFromId);
		const access = roleAccessFacts(userId, facts, atMs);
		return {
			isSuspended: access.isSuspended,
			get isModerator() {
				return access.isModerator;
			},
			get isAdministrator() {
				return access.isAdministrator;
			},
			get canManageCustomEmojis() {
				return evaluatePolicies({ userId, roles: selectApplicableRoles(facts.roles, facts.assignments, facts.user, atMs), basePolicies: facts.instance.basePolicies, uploadLimitBytes: Infinity }).canManageCustomEmojis;
			},
		};
	}

	function start(effect: 'refresh' | 'publish' | 'audit', work: () => Promise<unknown>) {
		const task = Promise.resolve().then(work).then(() => {}, error => {
			try {
				resources.logger.error('emoji.effect-failed', { effect, error });
			} catch { /* Diagnostics cannot change saved state or prevent draining. */ }
		});
		pending.add(task);
		void task.then(() => pending.delete(task));
	}

	const application = createEmojiAdmin({ ...createEmojiAdminReader(manager), readActor, idFromDate: ids.newId });
	const mutate = createEmojiMutations({
		...createEmojiMutationStore(manager), readActor, now: Date.now, newId: ids.newId,
		refreshLocal: () => start('refresh', () => resources.actorEmojis.refreshLocal()),
		publish: (type, body) => start('publish', () => resources.postingStream.broadcast(type, body)),
		audit: entry => start('audit', () => appendModerationLog(manager, entry, ids.newId)),
	});
	const app = createApiEndpoints({
		authenticate: createTokenAuthenticator(manager, resources.logger), logger: resources.logger,
		endpoints: [
			...['admin/emoji/list', 'admin/emoji/list-remote', 'v2/admin/emoji/list'].map(name => ({
				name, access: { requireCredential: true, kind: 'read:admin:emoji' },
				handle: (access: AccessRequest, input: unknown) => name.startsWith('v2/') ? application.listV2(access, input, Date.now()) : application.list(access, input, Date.now(), name.endsWith('list-remote')),
				errors: policyError,
			})),
			...mutationOperations.map(operation => ({
				name: `admin/emoji/${operation}`, access: { requireCredential: true, kind: 'write:admin:emoji' },
				handle: mutate[operation],
				errors(error: unknown) {
					if (error instanceof EmojiMutationError) {
						const detail = mutationErrors[operation]?.[error.code];
						return detail && { ...detail, code: error.code };
					}
					return policyError(error);
				},
			})),
		],
	});

	return { app, async idle() {
		while (pending.size > 0) {
			await Promise.all([...pending]);
		}
	} };
}
