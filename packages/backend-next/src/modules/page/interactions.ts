/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { AccessDenied, compileInput, requireCredential } from '../access/public.js';
import type { AccessFacts, AccessRequest } from '../access/public.js';

export interface PageInteractionPorts {
	readActor(id: string): Promise<AccessFacts & { movedToUri: string | null }>;
	findPage(query: { pageId: string }): Promise<{ id: string; userId: string } | null>;
	findLike(pageId: string, userId: string): Promise<{ id: string } | null>;
	insertLike(row: { id: string; pageId: string; userId: string }): Promise<void>;
	deleteLike(id: string): Promise<void>;
	changeCount(id: string, delta: 1 | -1): Promise<void>;
	countFailed(error: unknown, pageId: string): void;
	newId(): string;
}
export class PageInteractionError extends Error {
	constructor(readonly code: string, readonly id: string, message: string) {
		super(message);
	}
}
const input = compileInput<{ pageId: string }>({ type: 'object', properties: { pageId: { type: 'string', format: 'misskey:id' } }, required: ['pageId'] });

export function createPageInteractions(ports: PageInteractionPorts) {
	const pending = new Set<Promise<void>>();
	return {
		async execute(operation: 'like' | 'unlike', access: AccessRequest, raw: unknown) {
			const actor = requireCredential(access.credential);
			const facts = await ports.readActor(actor.userId);
			if (facts.isSuspended) {
				throw new AccessDenied('YOUR_ACCOUNT_SUSPENDED');
			}
			if (facts.movedToUri) {
				throw new PageInteractionError('YOUR_ACCOUNT_MOVED', '56f20ec9-fd06-4fa5-841b-edd6d7d4fa31', 'You have moved your account.');
			}
			access.authorizeFacts(facts);
			const { pageId } = input(raw);
			const page = await ports.findPage({ pageId });
			if (!page) {
				throw new PageInteractionError('NO_SUCH_PAGE', operation === 'like' ? 'cc98a8a2-0dc3-4123-b198-62c71df18ed3' : 'a0d41e20-1993-40bd-890e-f6e560ae648e', 'No such page.');
			}
			if (operation === 'like' && page.userId === actor.userId) {
				throw new PageInteractionError('YOUR_PAGE', '28800466-e6db-40f2-8fae-bf9e82aa92b8', 'You cannot like your page.');
			}
			const like = await ports.findLike(page.id, actor.userId);
			if (operation === 'like') {
				if (like) {
					throw new PageInteractionError('ALREADY_LIKED', 'd4c1edbe-7da2-4eae-8714-1acfd2d63941', 'The page has already been liked.');
				}
				await ports.insertLike({ id: ports.newId(), pageId: page.id, userId: actor.userId });
			} else {
				if (!like) {
					throw new PageInteractionError('NOT_LIKED', 'f5e586b0-ce93-4050-b0e3-7f31af5259ee', 'You have not liked that page.');
				}
				await ports.deleteLike(like.id);
			}
			// Pinned endpoints commit the row first and start a separate, unawaited counter update.
			const update = ports.changeCount(page.id, operation === 'like' ? 1 : -1).catch(error => {
				try {
					ports.countFailed(error, page.id);
				} catch {
					// Diagnostics must not produce an unhandled rejection after a successful response.
				}
			});
			pending.add(update);
			void update.finally(() => {
				pending.delete(update);
			});
		},
		async idle() {
			await Promise.all([...pending]);
		},
	};
}
