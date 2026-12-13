/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { packNotePage } from './pack-note-page.js';
import { readFanoutTimeline } from './fanout-timeline.js';
import { planPagination } from '../shared/pagination.js';
import type { MiFanoutTimelinePolicy, MiFanoutTimelinePorts } from './fanout-timeline.js';
import type { NoteFacts, NoteFactsReader } from './model.js';
import type { PaginationInput, PaginationPlan } from '../shared/pagination.js';

export interface MiChannelTimelineInput extends PaginationInput {
	channelId: string;
	limit: number;
	allowPartial: boolean;
}

export interface MiChannelTimelinePorts extends MiFanoutTimelinePorts {
	channelExists(channelId: string): Promise<boolean>;
	settings(): Promise<MiFanoutTimelinePolicy & { enableFanoutTimeline: boolean }>;
	readDb(channelId: string, page: PaginationPlan, limit: number, settings: MiFanoutTimelinePolicy, viewerId: string | null, now: number): Promise<NoteFacts[]>;
	packer: Pick<NoteFactsReader, 'readNotes' | 'readMaterials'>;
}

export class MiChannelTimelineNotFound extends Error {}

export function createChannelTimeline(ports: MiChannelTimelinePorts, idFromDate: (date: number) => string) {
	return async (input: MiChannelTimelineInput, viewerId: string | null, now: number) => {
		const { channelId, limit, allowPartial } = input;
		const page = planPagination({
			untilId: input.untilId ?? (input.untilDate ? idFromDate(input.untilDate) : undefined),
			sinceId: input.sinceId ?? (input.sinceDate ? idFromDate(input.sinceDate) : undefined),
		}, idFromDate);
		if (!await ports.channelExists(channelId)) {
			throw new MiChannelTimelineNotFound();
		}

		const settings = await ports.settings();
		const dbFallback = (bounds: PaginationPlan, count: number) => ports.readDb(channelId, bounds, count, settings, viewerId, now);
		const roots = settings.enableFanoutTimeline
			? await readFanoutTimeline(ports, {
				names: [`channelTimeline:${channelId}`],
				page, limit, allowPartial, settings, viewerId, dbFallback,
				withRenotes: true,
				ignoreAuthorChannelFromMute: true,
			})
			: await dbFallback(page, limit);
		return packNotePage(roots, ports.packer, viewerId, now, { olderThanId: viewerId === null ? undefined : idFromDate(now - 2000) });
	};
}
