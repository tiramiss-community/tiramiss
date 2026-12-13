/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { randomUUID } from 'node:crypto';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createPollVoteEndpoint } from '../http/poll-vote-api.js';
import { createPollRecommendationHttp } from './poll-recommendation-http.js';
import { createNoteDeleteApi } from '../http/note-delete-api.js';
import { createPollVoteStore } from '../platform/database/poll-vote.js';
import { createNoteDeleter } from '../platform/database/note-deleter.js';
import { createNoteDeleteRateLimiter } from '../platform/note-delete-rate-limit.js';
import { createNoteApi } from '../http/note-api.js';
import { createChannelTimelineHttp } from './channel-timeline-http.js';
import { createFeaturedNotesHttp } from './featured-notes-http.js';
import { createPublicTimelinesHttp } from './public-timelines-http.js';
import { createRelatedNotesApi } from '../http/related-notes-api.js';
import { createRelatedNotesReader } from '../platform/database/related-notes.js';
import { createNotesListApi } from '../http/notes-list-api.js';
import { createListNotes, createRelatedNotes } from '../modules/note/public.js';
import { createNotesListReader } from '../platform/database/note-list.js';
import { createNoteCreateApi } from '../http/note-create-api.js';
import { createNoteRateLimiter } from '../platform/note-rate-limit.js';
import { createDeleteNote, createUnrenote, removeNote, createShowNote, readNotePlan, renderNote, createPollVote } from '../modules/note/public.js';
import { createHostRules, renderDeletedNoteActivity } from '../modules/federation/public.js';
import { readFromPrimary } from '../platform/database/primary-read.js';
import { createNoteReader } from '../platform/database/note-reader.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createIdCodec } from '../platform/id-codec.js';
import { createNoteApplication } from './note.js';
import { createRemoteUsers } from './remote-users.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';
import type { Hono } from 'hono';
import type { NoteDeletionPorts } from '../modules/note/public.js';

export function prepareNoteRoutes(resources: RuntimeResources, config: RuntimeConfig) {
	const manager = resources.dataSource.manager;
	const codec = createIdCodec(config.id);
	const mediaOptions = { ...config.noteMedia, url: config.url, createdAtFromId: codec.createdAtFromId };
	const reader = createNoteReader(manager, resources.reactionsRedis, mediaOptions, resources.actorEmojis);
	const show = createShowNote(reader);
	const list = createListNotes(createNotesListReader(manager, resources.reactionsRedis, mediaOptions, resources.actorEmojis), codec.newId);
	const related = createRelatedNotes({
		...createRelatedNotesReader(manager, resources.reactionsRedis, mediaOptions, resources.actorEmojis),
		settings: () => resources.meta.fetch(),
		packer: reader,
	}, codec.newId);
	const create = createNoteApplication({
		dataSource: resources.dataSource, roleMaterials: resources.roleMaterials, ids: codec, clock: Date.now,
		remoteUsers: createRemoteUsers(resources, config),
		limit: createNoteRateLimiter(resources.redis),
		afterSaved: input => resources.notePostSave.start(input),
	});
	const deleter = createNoteDeleter(manager, codec.createdAtFromId);
	const deletionPorts: NoteDeletionPorts = {
		...deleter,
		limit: createNoteDeleteRateLimiter(resources.redis),
		renderActivity: (snapshot, now) => renderDeletedNoteActivity(snapshot, {
			selfUrl: config.url, now, randomId: randomUUID(), isLocalUri: createHostRules(new URL(config.url).host).isUriLocal,
		}),
		start: resources.notePostDelete.start,
		publishDeleted: (snapshot, occurredAtMs) => resources.notePostDelete.start({ kind: 'stream', snapshot, occurredAtMs }),
	};
	const deletion = createDeleteNote(deletionPorts);
	const unrenote = createUnrenote({
		readActor: deletionPorts.readActor,
		limit: createNoteDeleteRateLimiter(resources.redis, 'notes/unrenote'),
		readTarget: deleter.readTarget,
		readOwnRenotes: deleter.readOwnRenotes,
		startRemoval: (snapshot, userId, now) => {
			resources.notePostDelete.trackRemoval(removeNote(snapshot, userId, now, deletionPorts), snapshot.id, userId);
		},
	});
	const authenticate = createTokenAuthenticator(manager, resources.logger);
	const vote = createPollVote({ ...createPollVoteStore(manager), ...resources.pollVoteEffects, newId: codec.newId });
	const readCreatedNote = (id: string, viewerId: string, now: number) => readFromPrimary(resources.dataSource, async primary => {
		// The saved note and Poll may not have reached a replica when the create response is rendered.
		const createdReader = createNoteReader(primary, resources.reactionsRedis, { ...config.noteMedia, url: config.url, createdAtFromId: codec.createdAtFromId }, resources.actorEmojis);
		const notes = await readNotePlan([id], createdReader.readNotes);
		return renderNote(id, await createdReader.readMaterials(notes, viewerId, now), viewerId, now);
	});
	return { authenticate, deletion, unrenote, show, list, related, create, vote, reader, readCreatedNote, pollRecommendation: createPollRecommendationHttp(resources, config), publicTimelines: createPublicTimelinesHttp(resources, config, authenticate),
		featuredNotes: createFeaturedNotesHttp(resources, config, authenticate),
		channelTimeline: createChannelTimelineHttp(resources, config, authenticate) };
}

export function registerNoteRoutes(app: Hono, resources: RuntimeResources, prepared: ReturnType<typeof prepareNoteRoutes>) {
	const { authenticate, deletion, unrenote, show, list, related, create, vote, readCreatedNote } = prepared;
	return app
		.route('/', prepared.pollRecommendation)
		.route('/', prepared.publicTimelines)
		.route('/', prepared.featuredNotes)
		.route('/', prepared.channelTimeline)
		.route('/', createRelatedNotesApi({ authenticate, logger: resources.logger }, related))
		.route('/', createApiEndpoints({ authenticate, endpoints: [createPollVoteEndpoint(vote)], logger: resources.logger }))
		.route('/', createNotesListApi({ authenticate, listNotes: list.listNotes, logger: resources.logger }))
		.route('/', createNoteDeleteApi({ authenticate, deleteNote: deletion.deleteNote, logger: resources.logger }))
		.route('/', createNoteDeleteApi({ authenticate, deleteNote: unrenote.unrenote, logger: resources.logger, endpoint: 'unrenote' }))
		.route('/', createNoteApi({ authenticate, showNote: show.showNote, logger: resources.logger }))
		.route('/', createNoteCreateApi({
			authenticate, createNote: create.createNote, logger: resources.logger,
			readCreatedNote,
		}));
}
