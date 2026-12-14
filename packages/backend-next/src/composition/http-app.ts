/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createUserMuteHttp } from './user-mute.js';
import { createUserMuteListHttp } from './user-mute-list-http.js';
import { createChannelMuteHttp } from './channel-mute.js';
import { createChannelMuteListHttp } from './channel-mute-list-http.js';
import { Hono } from 'hono';
import { createBrowserControlApi } from '../http/browser-control-api.js';
import { serverHeaders } from '../http/server-headers.js';
import { createPublicStatsHttp } from './public-stats-http.js';
import { createRetentionHttp } from './retention-http.js';
import { createBubbleGameHttp } from './bubble-game-http.js';
import { createHealthHttpApp } from '../http/health.js';
import { MiUserIp } from 'backend-upstream/entities';
import { apiIpLogging } from '../http/api-ip-log.js';
import { createApiIpLog } from '../platform/api-ip-log.js';
import { createNoteChartsApi, createUsersChartsApi, createDriveChartsApi } from '../http/note-charts-api.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { getStaticAssetsPath } from '../http/static-assets-api.js';
import { createAdminStatsHttp } from './admin-stats-http.js';
import { createStaticAssetsHttp } from './static-assets-http.js';
import { createAdAdminHttp } from './ad-admin-http.js';
import { createSystemWebhookAdminHttp } from './system-webhook-admin-http.js';
import { createAvatarDecorationAdminHttp } from './avatar-decoration-admin-http.js';
import { createAvatarDecorationsHttp } from './avatar-decorations-http.js';
import { createHashtagCatalogHttp } from './hashtag-catalog-http.js';
import { createUserSearchHttp } from './user-search-http.js';
import { createNoteSearchHttp } from './note-search-http.js';
import { createAnnouncementsHttp } from './announcements-http.js';
import { createPinnedUsersHttp } from './pinned-users-http.js';
import { createPublicStatusHttp } from './public-status-http.js';
import { createPublicEmojisHttp } from './public-emojis-http.js';
import { createUserRelationHttp } from './user-relation-http.js';
import { createExternalResourcesHttp } from './external-resources-http.js';
import { createPromoHttp } from './promo-http.js';
import { createReversiHttp } from './reversi-read-http.js';
import { createNoteDraftHttp } from './note-draft-http.js';
import { createNoteTranslateHttp } from './note-translate-http.js';
import { createNoteStateReadHttp } from './note-state-read-http.js';
import { createNotePersonalStateHttp } from './note-personal-state-http.js';
import { createAdminInvitesHttp } from './admin-invites-http.js';
import { createAccountEmailHttp } from './account-email-http.js';
import { createInvitesHttp } from './invites-http.js';
import { createRegistryHttp } from './registry-http.js';
import { createChatRoomsHttp } from './chat-rooms-http.js';
import { createClipManagementHttp } from './clip-management-http.js';
import { createAntennaManagementHttp } from './antenna-management-http.js';
import { createAntennaReadHttp } from './antenna-read-http.js';
import { createListRoleTimelinesHttp } from './list-role-timelines-http.js';
import { createUserMemoHttp } from './user-memo-http.js';
import { createUserPinsHttp } from './user-pins-http.js';
import { createUserWebhookHttp } from './user-webhook-http.js';
import { createUserListsHttp } from './user-lists-http.js';
import { createPushRegistrationHttp } from './push-registration-http.js';
import { createGalleryListsHttp } from './gallery-lists-http.js';
import { createGalleryHttp } from './gallery-http.js';
import { createChannelFollowHttp } from './channel-follow-http.js';
import { createChannelManagementHttp } from './channel-management-http.js';
import { createFlashHttp } from './flash-http.js';
import { createPagesHttp } from './pages-http.js';
import { createDriveFileMutationsHttp } from './drive-file-update-http.js';
import { createDriveFilesHttp } from './drive-files-http.js';
import { createDriveFoldersHttp } from './drive-folders-http.js';
import { registerHttpAppWork } from './http-app-work.js';
import { createInstanceAdminHttp } from './instance-admin-http.js';
import { createAdminUsersHttp } from './admin-users-http.js';
import { createAbuseReportsHttp } from './abuse-reports-http.js';
import { createModerationLogsHttp } from './moderation-logs-http.js';
import { createInstanceReadHttp } from './instance-read-http.js';
import { createUrlPreviewHttp } from './url-preview-http.js';
import { createPublicDocumentsHttp } from './public-documents-http.js';
import { createEmojiImagesHttp } from './emoji-images-http.js';
import { createAvatarImagesHttp } from './avatar-images-http.js';
import { createUserFeedsHttp } from './user-feeds-http.js';
import { createNodeInfoHttp } from './nodeinfo-http.js';
import { createWebfingerHttp } from './webfinger-http.js';
import { createFollowCollectionsHttp } from './follow-collections-http.js';
import { createOutboxHttp } from './outbox-http.js';
import { createEmojiHttp } from './emoji-http.js';
import { createAdminEmojisHttp } from './admin-emojis-http.js';
import { createFeaturedHttp } from './featured-http.js';
import { createActorHttp } from './actor-http.js';
import { prepareNoteRoutes, registerNoteRoutes } from './note-routes.js';
import { createRoleHttpApp } from './role-http.js';
import { createTestControlsHttp } from './test-controls-http.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';
import type { HttpAccessLog } from '../http/access-log.js';

export function createBackendHttpApp(resources: RuntimeResources, config: RuntimeConfig, queueApi?: Hono, isReady: () => boolean = () => true, accessLog?: Pick<HttpAccessLog, 'middleware' | 'fallback'>) {
	const note = prepareNoteRoutes(resources, config);
	const drafts = createNoteDraftHttp(resources, config, note.reader);
	const chatRooms = createChatRoomsHttp(resources, config);
	const clipManagement = createClipManagementHttp(resources, config);
	const antennaManagement = createAntennaManagementHttp(resources, config);
	const antennaRead = createAntennaReadHttp(resources, config, note.authenticate);
	const userWebhooks = createUserWebhookHttp(resources, config);
	const registry = createRegistryHttp(resources, config);
	const userPins = createUserPinsHttp(resources, config);
	const userMuteList = createUserMuteListHttp(resources, config);
	const folders = createDriveFoldersHttp(resources, config);
	const fileMutations = createDriveFileMutationsHttp(resources, config);
	const reversi = createReversiHttp(resources, config);
	const pages = createPagesHttp(resources, config);
	const flash = createFlashHttp(resources, config);
	const gallery = createGalleryHttp(resources, config);
	const galleryLists = createGalleryListsHttp(resources, config);
	const announcements = createAnnouncementsHttp(resources, config);
	const pinnedUsers = createPinnedUsersHttp(resources, config);
	const adminInvites = createAdminInvitesHttp(resources, config);
	const adAdmin = createAdAdminHttp(resources, config);
	const systemWebhookAdmin = createSystemWebhookAdminHttp(resources, config);
	const avatarDecorationAdmin = createAvatarDecorationAdminHttp(resources, config);
	const adminEmojis = createAdminEmojisHttp(resources, config);
	const adminUsers = createAdminUsersHttp(resources, config);
	const abuseReports = createAbuseReportsHttp(resources, config);
	const moderationLogs = createModerationLogsHttp(resources, config);
	const userSearch = createUserSearchHttp(resources, config);
	const app = new Hono({ getPath: getStaticAssetsPath });
	if (accessLog) {
		app.use('*', accessLog.middleware);
	}
	app
		.use('*', serverHeaders(config, async () => (await resources.meta.fetch()).allowExternalApRedirect))
		.route('/', createBrowserControlApi({
			url: config.url, reportError: (error, id) => resources.logger.error('client.browser-control-failed', { error, id }),
		}))
		.route('/', createHealthHttpApp(() => resources.health(), isReady))
		.use('/api/*', apiIpLogging((userId, ip) => ipLog.record(userId, ip), config.trustProxy))
		.route('/', createPublicStatsHttp(resources))
		.route('/', createRetentionHttp(resources))
		.route('/', createDriveChartsApi(resources.noteCharts, { authenticate: createTokenAuthenticator(resources.dataSource.manager, resources.logger), logger: resources.logger }))
		.route('/', createUsersChartsApi(resources.noteCharts, { authenticate: createTokenAuthenticator(resources.dataSource.manager, resources.logger), logger: resources.logger }))
		.route('/', createNoteStateReadHttp(resources, config))
		.route('/', antennaRead.app)
		.route('/', createListRoleTimelinesHttp(resources, config, note.authenticate))
		.route('/', drafts.app)
		.route('/', createNoteChartsApi(resources.noteCharts, { authenticate: createTokenAuthenticator(resources.dataSource.manager, resources.logger), logger: resources.logger }))
		.route('/', registry.app)
		.route('/', createRoleHttpApp(resources, config))
		.route('/', createUserMemoHttp(resources, config))
		.route('/', userSearch.app)
		.route('/', createNoteSearchHttp(resources, config, note.authenticate))
		.route('/', userPins.app)
		.route('/', userWebhooks.app)
		.route('/', chatRooms.app)
		.route('/', clipManagement.app)
		.route('/', antennaManagement.app)
		.route('/', createUserListsHttp(resources, config))
		.route('/', createBubbleGameHttp(resources, config))
		.route('/', createPushRegistrationHttp(resources, config))
		.route('/', createAccountEmailHttp(resources, config))
		.route('/', createInvitesHttp(resources, config))
		.route('/', adminInvites.app)
		.route('/', createPromoHttp(resources, config))
		.route('/', reversi.app)
		.route('/', createNoteTranslateHttp(resources, config))
		.route('/', createHashtagCatalogHttp(resources))
		.route('/', announcements.app)
		.route('/', pinnedUsers.app)
		.route('/', createUserRelationHttp(resources))
		.route('/', createChannelMuteHttp(resources))
		.route('/', createChannelMuteListHttp(resources, config))
		.route('/', createUserMuteHttp(resources))
		.route('/', userMuteList.app)
		.route('/', createDriveFilesHttp(resources, config))
		.route('/', fileMutations.app)
		.route('/', pages.app)
		.route('/', flash.app)
		.route('/', createChannelManagementHttp(resources, config))
		.route('/', createChannelFollowHttp(resources, config))
		.route('/', gallery.app)
		.route('/', galleryLists.app)
		.route('/', createExternalResourcesHttp(resources, config))
		.route('/', createUserFeedsHttp(resources, config))
		.route('/', createActorHttp(resources, config))
		.route('/', createInstanceAdminHttp(resources))
		.route('/', moderationLogs.app)
		.route('/', adminUsers.app)
		.route('/', abuseReports.app)
		.route('/', createInstanceReadHttp(resources, config))
		.route('/', createAdminStatsHttp(resources, config))
		.route('/', createUrlPreviewHttp(resources))
		.route('/', createWebfingerHttp(resources, config))
		.route('/', createNodeInfoHttp(resources, config))
		.route('/', createFeaturedHttp(resources, config))
		.route('/', createFollowCollectionsHttp(resources, config))
		.route('/', createOutboxHttp(resources, config))
		.route('/', createEmojiHttp(resources, config))
		.route('/', createPublicStatusHttp(resources))
		.route('/', createPublicEmojisHttp(resources))
		.route('/', adminEmojis.app)
		.route('/', createAvatarDecorationsHttp(resources))
		.route('/', systemWebhookAdmin.app)
		.route('/', avatarDecorationAdmin.app)
		.route('/', adAdmin.app)
		.route('/', createPublicDocumentsHttp(resources, config))
		.route('/', createStaticAssetsHttp(config))
		.route('/', createEmojiImagesHttp())
		.route('/', createAvatarImagesHttp(resources, config))
		.route('/', createNotePersonalStateHttp(resources, config))
		.route('/', folders.app);
	for (const idle of [
		() => chatRooms.idle(),
		() => antennaManagement.idle(),
		() => antennaRead.idle(),
		userWebhooks.idle,
		userPins.idle,
		userMuteList.idle,
		() => registry.idle(),
		() => flash.idle(),
		() => folders.idle(),
		() => fileMutations.idle(),
		() => reversi.idle(),
		() => pages.idle(),
		() => announcements.idle(),
		() => pinnedUsers.idle(),
		() => systemWebhookAdmin.idle(),
		() => avatarDecorationAdmin.idle(),
		adminEmojis.idle,
		moderationLogs.idle,
		adminUsers.idle,
		abuseReports.idle,
		() => adAdmin.idle(),
		() => adminInvites.idle(),
		() => ipLog.close(),
	]) {
		registerHttpAppWork(app, idle);
	}
	registerHttpAppWork(app, drafts.idle);
	registerHttpAppWork(app, userSearch.idle);
	registerNoteRoutes(app, resources, note);
	registerHttpAppWork(app, () => clipManagement.idle());
	app.route('/', createTestControlsHttp(resources, config));
	registerHttpAppWork(app, gallery.idle);
	registerHttpAppWork(app, galleryLists.idle);
	if (queueApi) {
		app.route('/', queueApi);
	}
	if (accessLog) {
		// A final fallback distinguishes unmatched middleware from registered wildcard handlers.
		app.all('*', accessLog.fallback);
	}
	const ipLog = createApiIpLog({
		enabled: async () => (await resources.meta.fetch()).enableIpLogging,
		insert: row => resources.dataSource.getRepository(MiUserIp).createQueryBuilder().insert().values(row).orIgnore(true).execute(),
		now: () => new Date(),
		onError: error => resources.logger.error('api.ip-log-failed', { error }),
	});
	return app;
}
