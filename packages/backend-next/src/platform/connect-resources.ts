/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { openChannelFollowing } from '../composition/channel-follow.js';
import { openUserMuting } from '../composition/user-mute.js';
import { createChannelMuteRuntime } from '../composition/channel-mute.js';
import { createChannelMuteCache } from './channel-mute-cache.js';
import { createChannelMuteStore } from './database/channel-mute.js';
import { AGGREGATE_RETENTION, retentionSchedule, retentionJob } from './job-queue/retention.js';
import { CHECK_EXPIRED_MUTINGS, expiredMutingsSchedule, expiredMutingsJob } from './job-queue/expired-mutings.js';
import { CLEAN, dailyCleanupSchedule, dailyCleanupJob } from './job-queue/daily-cleanup.js';
import { createFavoriteAchievements } from '../composition/favorite-achievements.js';
import { createPostingNoteCharts } from '../composition/posting-note-charts.js';
import { createNoteCharts, createUsersCharts, createChartResync } from '../modules/chart/public.js';
import { createAnnouncementArchives } from '../modules/announcement/public.js';
import { createAnnouncementArchiveStore } from './database/announcement-archive.js';
import { createNoteChartStore } from './database/chart/store.js';
import { cleanObsoleteSystemSchedulers } from './job-queue/system-schedulers.js';
import { CLEAN_CHARTS, cleanChartsSchedule, cleanChartsJob } from './job-queue/clean-charts.js';
import { RESYNC_CHARTS, resyncChartsSchedule, resyncChartsJob } from './job-queue/resync-charts.js';
import { createNoteChartCounts } from './database/note-chart-counts.js';
import { createUserChartCounts } from './database/user-chart-counts.js';
import { startNoteChartFlush } from './note-chart-flush.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { createHealthCheck } from './health.js';
import { MiInstance, MiNote, MiUser, MiWebhook } from 'backend-upstream/entities';
import { Redis } from 'ioredis';
import { createPushSubscriptionCache } from './push-subscription-cache.js';
import { createPushRegistrationStore } from './database/push-registration.js';

import { CLEAN_REMOTE_NOTES, remoteNoteCleanupSchedule, remoteNoteCleanupJob } from './job-queue/clean-remote-notes.js';
import { createUrlPreview } from '../modules/url-preview/public.js';
import { createActorInstanceRegistration } from '../composition/actor-instance-registration.js';
import { createRemoteEmojis } from '../composition/remote-emojis.js';
import { createDefaultRolePolicies } from '../composition/default-role-policies.js';
import { createInstanceAdministration } from '../composition/instance-admin.js';
import { createUserHashtags } from '../composition/user-hashtags.js';
import { createOutboundHttpClient } from '../composition/outbound-http.js';
import { createPostingAntennas } from '../composition/posting-antennas.js';
import { createHostRules } from '../modules/federation/public.js';
import { createPostingHashtags } from '../composition/posting-hashtags.js';
import { createPostingFeatured } from '../composition/posting-featured.js';
import { createPostingTimelines } from '../composition/posting-timelines.js';
import { createPostingSearch } from '../composition/posting-search.js';
import { createPostingRoleTimelines } from '../composition/posting-role-timelines.js';
import { createPostingNotifications } from '../composition/posting-notifications.js';
import { createFederationKeys } from '../composition/federation-keys.js';
import { createDeliverCreatedNote, createDeliverToRelays, createDeliverDeletedNote, createDeliverPinnedChange, createDeliverQuestionUpdate } from '../modules/federation/public.js';
import { createPreviewFetcher } from './url-preview.js';
import { createRemoteEmojiRepository } from './database/remote-emojis.js';
import { createUserHashtagWriter } from './database/user-hashtags.js';
import { createRoleTimelineReader } from './database/role-timelines.js';
import { createFeaturedRanking } from './featured-ranking.js';
import { createNoteHashtagWriter, readHashtagRankingSettings } from './database/note-hashtags.js';
import { createHashtagRanking } from './hashtag-ranking.js';
import { createNoteAntennaReader } from './database/note-antennas.js';
import { readMeta } from './database/meta.js';
import { createActorEmojiCache } from './actor-emoji-cache.js';
import { createSystemWebhookDelivery } from '../modules/system-webhook/public.js';
import { createSystemWebhookCache } from './system-webhook-cache.js';
import { createSystemWebhookStore } from './database/system-webhooks.js';
import { createAvatarDecorationCache } from './avatar-decoration-cache.js';
import { createAvatarDecorationReader } from './database/avatar-decorations.js';
import { createMetaCache } from './meta-cache.js';
import { createInstanceMetadata } from './instance-metadata.js';
import { createInstanceLedger } from './instance-ledger.js';
import { createNoteInstanceCounts } from './note-instance-counts.js';
import { openNoteAntennas } from './note-antennas.js';
import { createTimelineCache } from './timeline-cache.js';
import { createNoteTimelineReader } from './database/note-timelines.js';
import { createPostingStream } from './posting-stream.js';
import { openUserWebhooks } from './user-webhooks.js';
import { createBusinessJobDefinitions, createBusinessJobProducers } from './job-queue/business-jobs.js';
import { createBusinessJobRuntime } from './job-queue/runtime.js';
import { createPollVoteEffects } from './poll-vote-effects.js';
import { createNotePostDelete } from './note-post-delete.js';
import { appendNoteDeleteAudit, readDeletionConcernedUsers } from './database/note-deleter.js';
import { createAcceptedRelayReader } from './database/accepted-relays.js';
import { signRsaSignature2017 } from './jsonld-signature.js';
import { createNotePostSave, createNotePostSaveWork } from './note-post-save.js';
import { createNotePostSaveCounts } from './database/note-post-save-counts.js';
import { readFromPrimary } from './database/primary-read.js';
import { createNoteActivityMaterialsReader, createNoteActivityReader } from './database/note-activity.js';
import { createDeliveryRecipientReader } from './database/delivery-recipients.js';
import { createIdCodec } from './id-codec.js';
import { openInternalEvents, roleMaterialTopic } from './internal-events.js';
import { openRoleMaterials } from './role-materials.js';
import { createRoleMaterialReader } from './database/role-materials.js';
import { ResourceScope } from './resource-scope.js';
import { DiagnosticError } from '../application/diagnostic-error.js';
import { createDataSource } from './database/data-source.js';
import type { RuntimeConfig } from '../config/types.js';
import type { Logger } from '../application/logger.js';

export async function connectResources(config: RuntimeConfig, logger: Logger) {
	const scope = new ResourceScope();
	let cancelled = false;
	let active = false;
	let reportFailure!: (error: Error) => void;
	const failure = new Promise<Error>(resolve => {
		reportFailure = resolve;
	});
	let closing = false;
	const close = () => {
		closing = true;
		return scope.close();
	};
	let timer: NodeJS.Timeout | undefined;
	const timeout = new DiagnosticError('STARTUP_TIMEOUT', { timeoutMs: config.processes.startupTimeoutMs });

	// 投入口の接続は再接続しない。起動を終えるまでは failure を見張る側がいないため、起動中に失った接続は覚えておき、起動を失敗させる。
	// 見逃すと、子は投入できない投入口のまま ready を返し、後続処理の失敗ログだけを残して動き続ける。
	let lostQueue: string | undefined;
	let lostTimelines = false;
	const onQueueLost = (queue: string) => () => {
		if (closing) {
			return;
		}
		if (active) {
			reportFailure(new DiagnosticError('JOB_QUEUE_REDIS_ENDED', { queue }));
		} else {
			lostQueue ??= queue;
		}
	};

	const initialize = async () => {
		const dataSource = createDataSource(config.database, config.processes.startupTimeoutMs, logger, config.redis);
		scope.defer(async () => {
			if (dataSource.isInitialized) {
				await dataSource.destroy();
			}
		});

		try {
			await dataSource.initialize();
		} finally {
			// Promise.race は接続作成を中断しない。期限後に完成したプールもここで解放する必要がある。
			if (cancelled && dataSource.isInitialized) {
				await dataSource.destroy();
			}
		}
		if (cancelled) {
			throw timeout;
		}

		const redis = new Redis({
			...config.redis,
			lazyConnect: true,
			connectTimeout: config.processes.startupTimeoutMs,
			// Redis は必須なので、再接続で起動失敗を先送りせず運用側へ失敗を返す。
			retryStrategy: () => null,
			maxRetriesPerRequest: 0,
			disconnectTimeout: 0,
		});
		redis.on('error', (error) => {
			logger.error('redis.error', { error });
		});
		scope.defer(async () => {
			if (redis.status === 'end') {
				return;
			}
			await new Promise<void>((resolve) => {
				redis.once('end', resolve);
				redis.disconnect();
			});
		});

		await redis.connect();
		if (cancelled) {
			throw timeout;
		}
		await redis.ping();
		if (cancelled) {
			throw timeout;
		}

		let reactionsRedis = redis;
		if (config.redisForReactions) {
			reactionsRedis = new Redis({
				...config.redisForReactions, lazyConnect: true, retryStrategy: () => null,
				maxRetriesPerRequest: 0, disconnectTimeout: 0, connectTimeout: config.processes.startupTimeoutMs,
			});
			reactionsRedis.on('error', error => logger.error('reactions-redis.error', { error }));
			reactionsRedis.on('end', () => {
				if (active && !closing) {
					reportFailure(new DiagnosticError('REACTIONS_REDIS_ENDED', {}));
				}
			});
			const connection = reactionsRedis;
			scope.defer(async () => {
				if (connection.status !== 'end') {
					await new Promise<void>(resolve => {
						connection.once('end', resolve);
						connection.disconnect();
					});
				}
			});
			await reactionsRedis.connect();
			await reactionsRedis.ping();
			if (cancelled) {
				throw timeout;
			}
		}

		let timelinesRedis = redis;
		if (config.redisForTimelines && config.redisForTimelines !== config.redis) {
			timelinesRedis = new Redis({
				...config.redisForTimelines, lazyConnect: true, retryStrategy: () => null,
				maxRetriesPerRequest: 0, disconnectTimeout: 0, connectTimeout: config.processes.startupTimeoutMs,
			});
			timelinesRedis.on('error', error => logger.error('timelines-redis.error', { error }));
			const connection = timelinesRedis;
			scope.defer(async () => {
				if (connection.status !== 'end') {
					await new Promise<void>(resolve => {
						connection.once('end', resolve);
						connection.disconnect();
					});
				}
			});
			await timelinesRedis.connect();
			await timelinesRedis.ping();
			if (cancelled) {
				throw timeout;
			}
		}
		timelinesRedis.on('end', () => {
			if (closing) {
				return;
			}
			if (active) {
				reportFailure(new DiagnosticError('TIMELINES_REDIS_ENDED', {}));
			} else {
				lostTimelines = true;
			}
		});

		const rolePublisher = new Redis({
			...config.redisForPubsub,
			disconnectTimeout: 0,
			lazyConnect: true,
			enableOfflineQueue: false,
			connectTimeout: config.processes.startupTimeoutMs,
			// 応答の止まった通知接続は、既存の必須接続喪失として終了させる。
			socketTimeout: config.processes.startupTimeoutMs,
			retryStrategy: () => null,
			maxRetriesPerRequest: 0,
		});
		rolePublisher.on('error', error => logger.error('role-pubsub.error', { error }));
		rolePublisher.on('end', () => {
			if (active && !closing) {
				// 再接続しない必須接続を失った子を残すと、Supervisorは障害を検知できない。
				reportFailure(new DiagnosticError('ROLE_PUBLISHER_ENDED', {}));
			}
		});
		scope.defer(async () => {
			if (rolePublisher.status !== 'end') {
				await new Promise<void>(resolve => {
					rolePublisher.once('end', resolve);
					rolePublisher.disconnect();
				});
			}
		});
		await rolePublisher.connect();
		await rolePublisher.ping();
		if (cancelled) {
			throw timeout;
		}

		const internalEvents = await openInternalEvents({
			subscriberConfig: config.redisForPubsub, url: config.url,
			privateRoleTopic: roleMaterialTopic(config.redisForPubsub.prefix),
			timeoutMs: config.processes.startupTimeoutMs,
			onError: error => logger.error('internal-events.error', { error }),
			registerCleanup: cleanup => scope.defer(cleanup),
		});
		if (cancelled) {
			throw timeout;
		}
		const channelFollowing = openChannelFollowing({ dataSource, redis, logger }, internalEvents, async (type, body) => {
			await rolePublisher.publish(new URL(config.url).host, JSON.stringify({ channel: 'internal', message: { type, body } }));
		});
		scope.defer(channelFollowing.close);
		const userMuting = openUserMuting({ dataSource, redis, logger }, config);
		scope.defer(userMuting.close);
		const channelMuteStore = createChannelMuteStore(dataSource.manager);
		const channelMuting = createChannelMuteRuntime({
			store: channelMuteStore,
			cache: createChannelMuteCache({ redis, events: internalEvents, read: channelMuteStore.read, onError: error => logger.error('channel-mute.cache-failed', { error }) }),
			id: config.id,
			publish: async (type, body) => {
				await rolePublisher.publish(new URL(config.url).host, JSON.stringify({ channel: 'internal', message: { type, body } }));
			},
			onError: error => logger.error('channel-mute.follow-up-failed', { error }),
		});
		scope.defer(channelMuting.close);
		const systemWebhooks = createSystemWebhookCache({ events: internalEvents, readActive: createSystemWebhookStore(dataSource).readActive });
		scope.defer(systemWebhooks.close);
		const avatarDecorations = createAvatarDecorationCache({ events: internalEvents, read: createAvatarDecorationReader(dataSource.manager) });
		scope.defer(avatarDecorations.close);
		const meta = createMetaCache({ events: internalEvents, read: () => readMeta(dataSource.manager), onError: error => logger.error('meta-cache.reload-failed', { error }) });
		scope.defer(meta.close);
		const defaultRolePolicies = createDefaultRolePolicies({ dataSource, meta, publisher: rolePublisher, url: config.url, logger, ids: createIdCodec(config.id) });
		scope.defer(defaultRolePolicies.close);
		const roleMaterials = await openRoleMaterials({
			events: internalEvents,
			source: createRoleMaterialReader(dataSource.manager),
			publisher: rolePublisher,
			subscriberConfig: { ...config.redisForPubsub, connectTimeout: config.processes.startupTimeoutMs },
			config: config.roleCache,
			registerCleanup: cleanup => scope.defer(cleanup),
		});
		if (cancelled) {
			await roleMaterials.close();
			throw timeout;
		}

		// 本家と同じくどの子も投入口を持つ。後続処理より先に登録し、後続処理の完了を待ってから閉じる。
		const jobConfig = {
			redis: config.redisForJobQueue, connectTimeoutMs: config.processes.startupTimeoutMs,
			deliverJobMaxAttempts: config.deliverJob.deliverJobMaxAttempts,
			deliverJobConcurrency: config.outboundHttp.deliverJobConcurrency, deliverJobPerSec: config.deliverJob.deliverJobPerSec,
		};
		const definitions = createBusinessJobDefinitions(jobConfig);
		const producer = createBusinessJobRuntime({ ...jobConfig, onError: event => {
			logger.error('job-queue.error', { queue: event.queue, error: event.error });
			if (event.reason === 'connection-ended') {
				onQueueLost(event.queue)();
			}
		} });
		scope.defer(producer.stop);
		await producer.runtime.ready(definitions.queues, { timeout: config.processes.startupTimeoutMs });
		if (cancelled) {
			throw timeout;
		}
		if (lostQueue !== undefined) {
			throw new DiagnosticError('JOB_QUEUE_REDIS_ENDED', { queue: lostQueue });
		}
		try {
			await producer.queue(definitions.aggregateRetention.options.queue!).upsertJobScheduler(AGGREGATE_RETENTION, retentionSchedule, retentionJob);
			await producer.queue(definitions.checkExpiredMutings.options.queue!).upsertJobScheduler(CHECK_EXPIRED_MUTINGS, expiredMutingsSchedule, expiredMutingsJob);
			await producer.queue(definitions.clean.options.queue!).upsertJobScheduler(CLEAN, dailyCleanupSchedule, dailyCleanupJob);
			await producer.queue(definitions.cleanRemoteNotes.options.queue!).upsertJobScheduler(CLEAN_REMOTE_NOTES, remoteNoteCleanupSchedule, remoteNoteCleanupJob);
			await producer.queue(definitions.resyncCharts.options.queue!).upsertJobScheduler(RESYNC_CHARTS, resyncChartsSchedule, resyncChartsJob);
			await producer.queue(definitions.cleanCharts.options.queue!).upsertJobScheduler(CLEAN_CHARTS, cleanChartsSchedule, cleanChartsJob);
			await cleanObsoleteSystemSchedulers(producer.queue(definitions.cleanCharts.options.queue!));
		} catch (error) {
			if (lostQueue !== undefined) {
				throw new DiagnosticError('JOB_QUEUE_REDIS_ENDED', { queue: lostQueue });
			}
			throw error;
		}
		const jobs = createBusinessJobProducers(producer, definitions, jobConfig);
		const announcementArchives = createAnnouncementArchives({
			...createAnnouncementArchiveStore(dataSource.manager), schedule: jobs.scheduleAnnouncementArchive, now: () => new Date(),
		});
		const webhooks = await openUserWebhooks({
			events: internalEvents, redis: config.redisForPubsub, url: config.url,
			readActive: () => readFromPrimary(dataSource, manager => manager.getRepository(MiWebhook).findBy({ active: true })),
			timeoutMs: config.processes.startupTimeoutMs, enqueue: jobs.enqueueWebhook, registerCleanup: cleanup => scope.defer(cleanup),
		});
		if (cancelled) {
			await webhooks.close();
			throw timeout;
		}

		const outboundHttp = createOutboundHttpClient(config);
		scope.defer(outboundHttp.close);
		const urlPreview = createUrlPreview({
			readSettings: () => readMeta(dataSource.manager),
			fetchSummary: createPreviewFetcher({ url: config.url, agents: outboundHttp.defaultAgents(), getJson: outboundHttp.getJson }),
			mediaProxy: config.noteMedia?.mediaProxy ?? `${config.url}/proxy`,
			now: Date.now,
		});
		scope.defer(urlPreview.close);
		const federationKeys = createFederationKeys({ dataSource, redis, logger }, config);
		const deliverToRelays = createDeliverToRelays({
			readAcceptedRelays: createAcceptedRelayReader({ manager: dataSource.manager, currentTime: Date.now }),
			attachLdSignature: async (activity, author) => {
				const key = await federationKeys.readUserKeypair(author.id);
				return signRsaSignature2017(activity, { privateKeyPem: key.privateKeyPem, creator: `${config.url}/users/${author.id}#main-key` }, new Date(), randomBytes(16).toString('hex'));
			},
			enqueue: jobs.deliverOne,
		});
		const recipients = createDeliveryRecipientReader(dataSource.manager);
		const deliverPinnedChange = createDeliverPinnedChange({
			readActor: id => dataSource.getRepository(MiUser).findOneOrFail({ where: { id }, select: { id: true, host: true } }),
			readFollowerInboxes: recipients.readFollowerInboxes,
			deliverToRelays, enqueue: jobs.deliverMany,
			selfUrl: config.url, newActivityId: randomUUID,
		});
		const postingSearch = createPostingSearch(dataSource.manager, config, logger);
		scope.defer(postingSearch.close);
		const postingStream = createPostingStream(rolePublisher, config.url);
		const readQuestionMaterials = createNoteActivityMaterialsReader(dataSource.manager, { ...config.noteMedia, url: config.url, createdAtFromId: createIdCodec(config.id).createdAtFromId });
		const deliverQuestionUpdate = createDeliverQuestionUpdate({
			async readNote(id) {
				const note = await dataSource.getRepository(MiNote).findOneBy({ id });
				return note && { userId: note.userId, localOnly: note.localOnly, readMaterials: () => readQuestionMaterials(note) };
			},
			readAuthor: id => dataSource.getRepository(MiUser).findOne({ where: { id }, select: { id: true, host: true } }),
			readFollowerInboxes: recipients.readFollowerInboxes,
			deliverToRelays,
			enqueue: jobs.deliverMany,
			selfUrl: config.url,
			currentTime: Date.now,
		});
		const pollVoteEffects = createPollVoteEffects({
			publish: postingStream.pollVoted, enqueue: jobs.deliverOne, deliverQuestionUpdate,
			selfUrl: config.url, currentTime: Date.now, logger,
		});
		scope.defer(pollVoteEffects.idle);
		const timelineCache = createTimelineCache(timelinesRedis, { createdAtFromId: createIdCodec(config.id).createdAtFromId, currentTime: Date.now, random: () => Math.random() });
		const pushSubscriptions = createPushSubscriptionCache({ redis, read: userId => createPushRegistrationStore(dataSource.manager).findAll({ userId }) });
		scope.defer(pushSubscriptions.close);
		const actorEmojis = createActorEmojiCache(dataSource.manager, redis);
		scope.defer(actorEmojis.close);
		const postingNotifications = createPostingNotifications({
			dataSource, reactionsRedis, postingStream, actorEmojis,
			webhook: (userId, type, note) => webhooks.enqueue(userId, { type, content: { note } }),
			roleTimelines: createPostingRoleTimelines({
				readRoleIds: createRoleTimelineReader(dataSource.manager, roleMaterials, createIdCodec(config.id).createdAtFromId).roleIds,
				cache: timelineCache, publish: postingStream.role, currentTime: Date.now,
			}),
		}, config);
		const antennaReader = createNoteAntennaReader(dataSource.manager);
		const antennas = await openNoteAntennas({
			events: internalEvents,
			reader: antennaReader, redis, subscriberConfig: config.redisForPubsub, url: config.url,
			timeoutMs: config.processes.startupTimeoutMs, currentTime: Date.now,
			onError: error => logger.error('note-antennas.cache-failed', { error }),
			registerCleanup: cleanup => scope.defer(cleanup),
		});
		if (cancelled) {
			await antennas.close();
			throw timeout;
		}
		const instanceLedger = createInstanceLedger({ manager: dataSource.manager, redis, newId: createIdCodec(config.id).newId });
		const fetchMetadata = createInstanceMetadata({ ledger: instanceLedger, redis, http: outboundHttp, clock: Date.now, reportFailure: (error, context) => logger.error('instance-metadata.failed', { ...context, error }) });
		const instanceAdministration = createInstanceAdministration({ dataSource, ledger: instanceLedger, fetchMetadata, logger, id: config.id });
		scope.defer(instanceAdministration.close);
		const actorInstanceRegistration = createActorInstanceRegistration({
			fetchMetadata,
			enabled: async () => (await meta.fetch()).enableStatsForFederatedInstances,
			fetchOrRegister: instanceLedger.fetchOrRegisterInstance,
			increment: async id => {
				await dataSource.getRepository(MiInstance).increment({ id }, 'usersCount', 1);
			},
		}, logger);
		scope.defer(actorInstanceRegistration.close);
		const noteInstanceCounts = createNoteInstanceCounts({
			enabled: async () => (await readMeta(dataSource.manager)).enableStatsForFederatedInstances,
			fetchOrRegister: instanceLedger.fetchOrRegisterInstance,
			increment: async (id, amount) => {
				await dataSource.getRepository(MiInstance).increment({ id }, 'notesCount', amount);
			},
			decrement: async id => {
				await dataSource.getRepository(MiInstance).decrement({ id }, 'notesCount', 1);
			},
			delayMs: process.env.NODE_ENV === 'test' ? 0 : 300000,
			onError: (error, details) => logger.error('note-instance-counts.failed', { error, ...details }),
		});
		scope.defer(noteInstanceCounts.close);
		const emojiIdCodec = createIdCodec(config.id);
		const remoteEmojis = createRemoteEmojis(createRemoteEmojiRepository(dataSource.manager), {
			now: Date.now,
			newId: () => emojiIdCodec.newId(Date.now()),
		}, (error, host) => logger.error('remote-emoji.tag-failed', { error, host }));
		scope.defer(remoteEmojis.close);
		const userHashtags = createUserHashtags({
			change: createUserHashtagWriter(dataSource.manager, () => createIdCodec(config.id).newId(Date.now())).change,
			ranking: createHashtagRanking(redis, Date.now),
			readSettings: () => readHashtagRankingSettings(dataSource.manager),
		}, logger);
		scope.defer(userHashtags.close);
		const chartStore = createNoteChartStore(dataSource, redis, error => logger.error('charts.unlock-failed', { error }));
		const usersCharts = createUsersCharts(chartStore, Date.now, createUserChartCounts(dataSource.manager));
		const noteCharts = {
			...createNoteCharts(chartStore, Date.now),
			resync: createChartResync(chartStore, Date.now, createNoteChartCounts(dataSource.manager), usersCharts.resync),
			users: usersCharts,
		};
		const postingNoteCharts = createPostingNoteCharts(noteCharts, async () => (await meta.fetch()).enableChartsForRemoteUser);
		const noteChartFlush = startNoteChartFlush(async () => {
			const saved = await Promise.allSettled([noteCharts.flush(), noteCharts.users.flush()]);
			const failures = saved.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
			if (failures.length > 0) {
				throw new AggregateError(failures, 'Chart flush failed');
			}
		}, error => logger.error('note-charts.flush-failed', { error }));
		// ResourceScope unwinds in reverse: accepted post-save/delete work must finish before the last flush.
		scope.defer(noteChartFlush.close);
		const notePostSave = createNotePostSave(createNotePostSaveWork({
			charts: async input => {
				if (input.createdSnapshot) {
					await postingNoteCharts(input.createdSnapshot.note, true, input.createdSnapshot.author ? input.createdSnapshot.author.host : input.createdSnapshot.note.userHost);
				}
			},
			instances: input => noteInstanceCounts.created(input.createdSnapshot?.author?.host ?? null),
			counts: createNotePostSaveCounts(dataSource.manager),
			hashtags: createPostingHashtags({
				mention: createNoteHashtagWriter(dataSource.manager, () => createIdCodec(config.id).newId(Date.now())).mention,
				ranking: createHashtagRanking(redis, Date.now),
				readSettings: () => readHashtagRankingSettings(dataSource.manager),
			}),
			featured: createPostingFeatured({
				add: createFeaturedRanking(redis, Date.now).add,
				currentTime: Date.now, random: () => Math.random(), createdAtFromId: createIdCodec(config.id).createdAtFromId,
			}),
			timelines: createPostingTimelines({
				reader: createNoteTimelineReader(dataSource.manager, config.perChannelMaxNoteCacheCount ?? 1000),
				cache: timelineCache,
				currentTime: Date.now, random: () => Math.random(),
			}),
			antennas: createPostingAntennas({ ...antennas, listContains: antennaReader.listContains, fullApAccount: createHostRules(new URL(config.url).host).fullApAccount, cache: timelineCache, publish: postingStream.antenna }),
			schedulePollEnded: jobs.schedulePollEnded,
			// 本家と同じく投稿を受けた子で表現と宛先を決め、送信は worker の子に任せる。
			deliver: postingNotifications.createdEvents(createDeliverCreatedNote({
				readNote: noteId => readFromPrimary(dataSource, manager => createNoteActivityReader(manager, { ...config.noteMedia, url: config.url, createdAtFromId: createIdCodec(config.id).createdAtFromId })(noteId)),
				readUsers: ids => readFromPrimary(dataSource, manager => createDeliveryRecipientReader(manager).readUsers(ids)),
				readFollowerInboxes: recipients.readFollowerInboxes,
				enqueue: jobs.deliverMany,
				deliverToRelays,
				selfUrl: config.url,
				currentTime: Date.now,
			}), postingSearch.index),
			currentTime: Date.now,
		}), logger);
		scope.defer(notePostSave.close);
		const deliverDeletedNote = createDeliverDeletedNote({
			readFollowerInboxes: recipients.readFollowerInboxes,
			readConcernedUsers: (snapshot: import('../modules/note/public.js').DeletedNoteSnapshot) => readDeletionConcernedUsers(dataSource.manager, snapshot),
			deliverToRelays,
			enqueue: jobs.deliverMany,
		});
		const notePostDelete = createNotePostDelete(async input => input.kind === 'charts'
			? postingNoteCharts({ ...input.snapshot.note, userHost: input.snapshot.noteHost }, false, input.snapshot.authorHost)
			: input.kind === 'instanceCounts'
			? noteInstanceCounts.deleted(input.snapshot.authorHost)
			: input.kind === 'search'
				? postingSearch.unindex(input.snapshot.note)
				: input.kind === 'stream'
					? postingStream.deleted({ id: input.snapshot.id, userId: input.snapshot.userId, visibility: input.snapshot.note.visibility, visibleUserIds: input.snapshot.auditNote.visibleUserIds as string[] }, input.occurredAtMs)
					: input.kind === 'delivery'
						? deliverDeletedNote(input)
						: appendNoteDeleteAudit(dataSource.manager, input, createIdCodec(config.id).newId), logger);
		scope.defer(notePostDelete.close);

		const favoriteAchievements = createFavoriteAchievements({ dataSource, postingStream, logger }, config);
		scope.defer(favoriteAchievements.close);

		if (lostQueue !== undefined) {
			throw new DiagnosticError('JOB_QUEUE_REDIS_ENDED', { queue: lostQueue });
		}
		if (lostTimelines || timelinesRedis.status !== 'ready') {
			throw new DiagnosticError('TIMELINES_REDIS_ENDED', {});
		}
		const health = createHealthCheck({ dataSource, redis, publisher: rolePublisher, subscriber: internalEvents, timelinesRedis, reactionsRedis }, config);
		active = true;
		return {
			health: health.check,
			channelFollowing, channelMuting, userMuting,
			favoriteAchievements,
			announcementArchives,
			scheduledNotes: jobs.scheduledNotes,
			clearAnnouncementArchive: jobs.clearAnnouncementArchive,
			scheduleAnnouncementArchive: jobs.scheduleAnnouncementArchive,
			noteCharts,
			actorEmojis,
			avatarDecorations, systemWebhooks,
			enqueueSystemWebhook: createSystemWebhookDelivery({ readActive: systemWebhooks.readActive, enqueue: jobs.enqueueSystemWebhook }),
			enqueueSystemWebhookTest: jobs.enqueueSystemWebhook,
			enqueueUserWebhookTest: jobs.enqueueWebhook,
			publishInternalEvent: async (type: string, body: object): Promise<void> => {
				await rolePublisher.publish(new URL(config.url).host, JSON.stringify({ channel: 'internal', message: { type, body } }));
			},
			meta,
			urlPreview,
			instanceAdministration,
			dataSource,
			redis,
			pushSubscriptions,
			reactionsRedis,
			timelinesRedis,
			roleMaterials,
			defaultRolePolicies,
			userHashtags,
			remoteEmojis,
			actorInstanceRegistration,
			notePostSave,
			notePostDelete,
			pollVoteEffects,
			deliverPinnedChange,
			enqueueAbuseReportDelivery: jobs.deliverOne,
			postingNotifications,
			postingStream,
			noteAntennas: antennas,
			noteInstanceCounts,
			federationKeys,
			outboundHttp,
			logger,
			close,
			failure,
		};
	};

	try {
		// Redis の connectTimeout は TCP 接続後の応答待ちを覆わないため、それだけには頼らない。
		return await Promise.race([
			initialize(),
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => {
					cancelled = true;
					reject(timeout);
				}, config.processes.startupTimeoutMs);
			}),
		]);
	} catch (error) {
		cancelled = true;
		try {
			await close();
		} catch (cleanupError) {
			logger.error('cleanup.failed', { error: cleanupError });
		}

		throw error;
	} finally {
		clearTimeout(timer);
	}
}
