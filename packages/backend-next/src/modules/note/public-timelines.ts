/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { planPagination } from '../shared/pagination.js';
import { readFanoutTimeline } from './fanout-timeline.js';
import { packNotePage } from './pack-note-page.js';
import type { PaginationInput, PaginationPlan } from '../shared/pagination.js';
import type { MiFanoutTimelinePolicy, MiFanoutTimelinePorts } from './fanout-timeline.js';
import type { NoteFacts, NoteFactsReader } from './model.js';

export type PublicTimeline = 'local' | 'global';

export interface PublicTimelineInput extends PaginationInput {
	limit: number;
	withFiles: boolean;
	withRenotes: boolean;
	withReplies?: boolean;
	allowPartial?: boolean;
}

type LocalTimelineList = 'localTimeline' | 'localTimelineWithFiles' | 'localTimelineWithReplies' | `localTimelineWithReplyTo:${string}`;

interface Policy extends MiFanoutTimelinePolicy {
	enableFanoutTimeline: boolean;
	enableFanoutTimelineDbFallback: boolean;
}

export interface PublicTimelinePorts extends MiFanoutTimelinePorts {
	policies(viewerId: string | null, now: number): Promise<{ ltlAvailable: boolean; gtlAvailable: boolean }>;
	settings(): Promise<Policy>;
	readDb(timeline: PublicTimeline, input: PublicTimelineInput, page: PaginationPlan, policy: Policy, viewerId: string | null): Promise<NoteFacts[]>;
	packer: Pick<NoteFactsReader, 'readNotes' | 'readMaterials'>;
}

export class PublicTimelineError extends Error {
	constructor(readonly code: 'LTL_DISABLED' | 'GTL_DISABLED' | 'BOTH_WITH_REPLIES_AND_WITH_FILES') {
		super(code);
	}
}

async function readLocalFanout(ports: PublicTimelinePorts, input: PublicTimelineInput, page: PaginationPlan, policy: Policy, viewerId: string | null) {
	const names: LocalTimelineList[] = input.withFiles ? ['localTimelineWithFiles'] : ['localTimeline'];
	if (input.withReplies) {
		names.push('localTimelineWithReplies');
	} else if (viewerId && !input.withFiles) {
		names.push(`localTimelineWithReplyTo:${viewerId}`);
	}
	return readFanoutTimeline(ports, {
		names, page, limit: input.limit, allowPartial: input.allowPartial, withRenotes: input.withRenotes, settings: policy, viewerId,
		dbFallback: (bounds, limit) => policy.enableFanoutTimelineDbFallback
			? ports.readDb('local', { ...input, limit }, bounds, policy, viewerId)
			: Promise.resolve([]),
	});
}

export function createPublicTimelines(ports: PublicTimelinePorts, idFromDate: (date: number) => string) {
	return async (timeline: PublicTimeline, input: PublicTimelineInput, viewerId: string | null, now: number) => {
		// LTL converts both bounds independently. GTL uses QueryService's ID precedence.
		const page = planPagination(timeline === 'local' ? {
			untilId: input.untilId ?? (input.untilDate ? idFromDate(input.untilDate) : undefined),
			sinceId: input.sinceId ?? (input.sinceDate ? idFromDate(input.sinceDate) : undefined),
		} : input, idFromDate);
		const policies = await ports.policies(viewerId, now);
		if (timeline === 'local' ? !policies.ltlAvailable : !policies.gtlAvailable) {
			throw new PublicTimelineError(timeline === 'local' ? 'LTL_DISABLED' : 'GTL_DISABLED');
		}
		if (timeline === 'local' && input.withReplies && input.withFiles) {
			throw new PublicTimelineError('BOTH_WITH_REPLIES_AND_WITH_FILES');
		}

		const settings = await ports.settings();
		const roots = timeline === 'local' && settings.enableFanoutTimeline
			? await readLocalFanout(ports, input, page, settings, viewerId)
			: await ports.readDb(timeline, input, page, settings, viewerId);
		return packNotePage(roots, ports.packer, viewerId, now);
	};
}
