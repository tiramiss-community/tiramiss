/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { expect, expectTypeOf, test } from 'vitest';
import { DataSource } from 'typeorm';
import { entities, MiAbuseUserReport, MiRole, MiUserMemo, MiUserNotePining, MiPageLike, MiRegistryItem, MiChannelFavorite, MiSignin, MiSystemWebhook, MiChatApproval, MiChatMessage, MiChatRoom, MiChatRoomInvitation, MiChatRoomMembership } from 'backend-upstream/entities';
import type { MiNote } from 'backend-upstream/entities';

test('loads copied entities without eagerly loading migration dependencies', async () => {
	const output = execFileSync(
		process.execPath,
		[
			'--input-type=module',
			'-e',
			`
  import 'reflect-metadata';
  import { createRequire } from 'node:module';
  await import('backend-upstream/entities');
  const require = createRequire(import.meta.url);
  console.log(Object.keys(require.cache).some(path => /node_modules\\/(re2|tinycolor2)\\//.test(path)));
 `,
		],
		{ encoding: 'utf8' },
	);
	expect(output.trim()).toBe('false');
	const source = new DataSource({ type: 'postgres', entities });
	// Metadata construction validates cyclic relation targets without opening a DB.
	await (source as unknown as { buildMetadatas(): Promise<void>; }).buildMetadatas();
	expect(source.getMetadata(MiRole).tableName).toBe('role');
	expect(source.getMetadata('MiNote').tableName).toBe('note');
	expect(source.getMetadata('MiNote').columns.find(column => column.propertyName === 'visibility')?.enum).toEqual(['public', 'home', 'followers', 'specified']);
	expectTypeOf<MiNote['visibility']>().toEqualTypeOf<'public' | 'home' | 'followers' | 'specified'>();
	expect(source.getMetadata('MiChannel').tableName).toBe('channel');
	const channelFavorite = source.getMetadata(MiChannelFavorite);
	expect(channelFavorite.tableName).toBe('channel_favorite');
	expect(channelFavorite.indices.some(index => index.isUnique && index.columns.map(column => column.propertyName).join(',') === 'userId,channelId')).toBe(true);
	for (const [property, table] of [['user', 'user'], ['channel', 'channel']] as const) {
		const relation = channelFavorite.relations.find(value => value.propertyName === property);
		expect(relation?.inverseEntityMetadata.tableName).toBe(table);
		expect(relation?.onDelete).toBe('CASCADE');
	}
	expect(source.getMetadata('MiNote').relations.find(relation => relation.propertyName === 'channel')?.inverseEntityMetadata.tableName).toBe('channel');
	expect(source.getMetadata('MiFollowing').relations.find(relation => relation.propertyName === 'follower')?.inverseEntityMetadata.tableName).toBe('user');
	expect(source.getMetadata('MiRelay').tableName).toBe('relay');
	const invite = source.getMetadata('MiRegistrationTicket');
	expect(invite.tableName).toBe('registration_ticket');
	expect(invite.indices.some(index => index.isUnique && index.columns.map(column => column.propertyName).join(',') === 'code')).toBe(true);
	for (const property of ['createdBy', 'usedBy']) {
		expect(invite.relations.find(relation => relation.propertyName === property)?.inverseEntityMetadata.tableName).toBe('user');
		expect(invite.relations.find(relation => relation.propertyName === property)?.onDelete).toBe('CASCADE');
	}
	expect(source.getMetadata('MiPoll').relations.find(relation => relation.propertyName === 'note')?.inverseEntityMetadata.tableName).toBe('note');
	expect(source.getMetadata('MiPollVote').tableName).toBe('poll_vote');
	expect(source.getMetadata('MiNoteReaction').tableName).toBe('note_reaction');
	expect(source.getMetadata('MiHashtag').tableName).toBe('hashtag');
	expect(source.getMetadata('MiAntenna').tableName).toBe('antenna');
	expect(source.getMetadata('MiAntenna').relations.find(value => value.propertyName === 'userList')?.inverseEntityMetadata.tableName).toBe('user_list');
	const pinMetadata = source.getMetadata(MiUserNotePining);
	expect(pinMetadata.tableName).toBe('user_note_pining');
	expect(pinMetadata.indices.some(index => index.isUnique && index.columns.map(column => column.propertyName).join(',') === 'userId,noteId')).toBe(true);
	for (const [property, table] of [['user', 'user'], ['note', 'note']] as const) {
		const relation = pinMetadata.relations.find(value => value.propertyName === property);
		expect(relation?.inverseEntityMetadata.tableName).toBe(table);
		expect(relation?.onDelete).toBe('CASCADE');
	}
	const report = source.getMetadata(MiAbuseUserReport);
	expect(report.tableName).toBe('abuse_user_report');
	expect(report.relations.map(relation => [relation.propertyName, relation.onDelete])).toEqual([
		['targetUser', 'CASCADE'], ['reporter', 'CASCADE'], ['assignee', 'SET NULL'],
	]);
	const memoMetadata = source.getMetadata(MiUserMemo);
	expect(memoMetadata.tableName).toBe('user_memo');
	expect(memoMetadata.indices.some(index => index.isUnique && index.columns.map(column => column.propertyName).join(',') === 'userId,targetUserId')).toBe(true);
	for (const property of ['user', 'targetUser']) {
		const relation = memoMetadata.relations.find(value => value.propertyName === property);
		expect(relation?.inverseEntityMetadata.tableName).toBe('user');
		expect(relation?.onDelete).toBe('CASCADE');
	}
	const pageLike = source.getMetadata(MiPageLike);
	expect(pageLike.tableName).toBe('page_like');
	expect(pageLike.indices.some(index => index.isUnique && index.columns.map(column => column.propertyName).join(',') === 'userId,pageId')).toBe(true);
	for (const [property, table] of [['user', 'user'], ['page', 'page']] as const) {
		const relation = pageLike.relations.find(value => value.propertyName === property);
		expect(relation?.inverseEntityMetadata.tableName).toBe(table);
		expect(relation?.onDelete).toBe('CASCADE');
	}
	const announcement = source.getMetadata('MiAnnouncement');
	expect(announcement.tableName).toBe('announcement');
	expect(announcement.relations.find(value => value.propertyName === 'user')?.onDelete).toBe('CASCADE');
	const announcementRead = source.getMetadata('MiAnnouncementRead');
	expect(announcementRead.tableName).toBe('announcement_read');
	expect(announcementRead.indices.some(index => index.isUnique && index.columns.map(column => column.propertyName).join(',') === 'userId,announcementId')).toBe(true);
	for (const property of ['user', 'announcement']) {
		expect(announcementRead.relations.find(value => value.propertyName === property)?.onDelete).toBe('CASCADE');
	}
	const promo = source.getMetadata('MiPromoNote');
	expect(promo.tableName).toBe('promo_note');
	expect(promo.primaryColumns.map(column => column.propertyName)).toEqual(['noteId']);
	expect(promo.relations.find(relation => relation.propertyName === 'note')?.onDelete).toBe('CASCADE');
	const promoRead = source.getMetadata('MiPromoRead');
	expect(promoRead.tableName).toBe('promo_read');
	expect(promoRead.indices.some(index => index.isUnique && index.columns.map(column => column.propertyName).join(',') === 'userId,noteId')).toBe(true);
	for (const property of ['user', 'note']) {
		expect(promoRead.relations.find(relation => relation.propertyName === property)?.onDelete).toBe('CASCADE');
	}
	const userIp = source.getMetadata('MiUserIp');
	expect(userIp.tableName).toBe('user_ip');
	expect(userIp.indices.some(index => index.isUnique && index.columns.map(column => column.propertyName).join(',') === 'userId,ip')).toBe(true);
	const favorite = source.getMetadata('MiNoteFavorite');
	expect(favorite.tableName).toBe('note_favorite');
	expect(favorite.indices.some(index => index.isUnique && index.columns.map(column => column.propertyName).join(',') === 'userId,noteId')).toBe(true);
	for (const property of ['user', 'note']) {
		expect(favorite.relations.find(relation => relation.propertyName === property)?.onDelete).toBe('CASCADE');
	}
	expect(source.getMetadata('MiAd').tableName).toBe('ad');
	expect(source.getMetadata('MiReversiGame').tableName).toBe('reversi_game');
	const subscription = source.getMetadata('MiSwSubscription');
	expect(subscription.tableName).toBe('sw_subscription');
	expect(subscription.relations.find(value => value.propertyName === 'user')?.onDelete).toBe('CASCADE');
	const registry = source.getMetadata(MiRegistryItem);
	expect(registry.tableName).toBe('registry_item');
	expect(registry.relations.find(value => value.propertyName === 'user')?.inverseEntityMetadata.tableName).toBe('user');
	expect(registry.relations.find(value => value.propertyName === 'user')?.onDelete).toBe('CASCADE');
	expect(registry.columns.find(value => value.propertyName === 'value')).toMatchObject({ type: 'jsonb', isNullable: true });
	expect(registry.columns.find(value => value.propertyName === 'scope')).toMatchObject({ isArray: true, length: '1024' });
	expect(registry.columns.find(value => value.propertyName === 'domain')).toMatchObject({ isNullable: true, length: '512' });
	expect(registry.indices.some(value => value.isUnique)).toBe(false);
	const bubble = source.getMetadata('MiBubbleGameRecord');
	expect(bubble.tableName).toBe('bubble_game_record');
	expect(bubble.relations.find(value => value.propertyName === 'user')?.inverseEntityMetadata.tableName).toBe('user');
	expect(bubble.relations.find(value => value.propertyName === 'user')?.onDelete).toBe('CASCADE');
	expect(bubble.columns.find(value => value.propertyName === 'isVerified')?.default).toBe(false);
	expect(bubble.columns.find(value => value.propertyName === 'logs')?.type).toBe('jsonb');
	const retention = source.getMetadata('MiRetentionAggregation');
	expect(retention.tableName).toBe('retention_aggregation');
	expect(retention.indices.some(index => index.isUnique && index.columns.map(column => column.propertyName).join(',') === 'dateKey')).toBe(true);
	expect(retention.columns.find(column => column.propertyName === 'userIds')?.isArray).toBe(true);
	expect(retention.columns.find(column => column.propertyName === 'data')?.type).toBe('jsonb');
	const listFavorite = source.getMetadata('MiUserListFavorite');
	expect(listFavorite.tableName).toBe('user_list_favorite');
	expect(listFavorite.relations.map(row => [row.propertyName, row.onDelete])).toEqual([['user', 'CASCADE'], ['userList', 'CASCADE']]);
	for (const [model, table, relatedTables] of [
		['MiClip', 'clip', ['user']],
		['MiClipNote', 'clip_note', ['note', 'clip']],
		['MiClipFavorite', 'clip_favorite', ['user', 'clip']],
		['MiGalleryPost', 'gallery_post', ['user']],
		['MiGalleryLike', 'gallery_like', ['user', 'gallery_post']],
	] as const) {
		const metadata = source.getMetadata(model);
		expect(metadata.tableName).toBe(table);
		expect(metadata.relations.map(relation => relation.inverseEntityMetadata.tableName)).toEqual(relatedTables);
		expect(metadata.relations.every(relation => relation.onDelete === 'CASCADE')).toBe(true);
	}
	for (const [model, table, relations] of [
		[MiChatApproval, 'chat_approval', [['user', 'user', 'CASCADE'], ['other', 'user', 'CASCADE']]],
		[MiChatMessage, 'chat_message', [['fromUser', 'user', 'CASCADE'], ['toUser', 'user', 'CASCADE'], ['toRoom', 'chat_room', 'CASCADE'], ['file', 'drive_file', 'SET NULL']]],
		[MiChatRoom, 'chat_room', [['owner', 'user', 'CASCADE']]],
		[MiChatRoomInvitation, 'chat_room_invitation', [['user', 'user', 'CASCADE'], ['room', 'chat_room', 'CASCADE']]],
		[MiChatRoomMembership, 'chat_room_membership', [['user', 'user', 'CASCADE'], ['room', 'chat_room', 'CASCADE']]],
	] as const) {
		const metadata = source.getMetadata(model);
		expect(metadata.tableName).toBe(table);
		expect(metadata.relations.map(relation => [
			relation.propertyName, relation.inverseEntityMetadata.tableName, relation.onDelete,
		])).toEqual(relations);
	}
	for (const [model, columns] of [
		[MiChatApproval, ['userId', 'otherId']],
		[MiChatRoomInvitation, ['userId', 'roomId']],
		[MiChatRoomMembership, ['userId', 'roomId']],
	] as const) {
		const unique = source.getMetadata(model).indices.filter(index => index.isUnique);
		expect(unique.map(index => index.columns.map(column => column.propertyName))).toEqual([columns]);
	}
	expect(source.getMetadata('MiNoteDraft').tableName).toBe('note_draft');
	const signin = source.getMetadata(MiSignin);
	expect(signin.tableName).toBe('signin');
	expect(signin.indices.some(index => index.columns.map(column => column.propertyName).join(',') === 'userId')).toBe(true);
	expect(signin.columns.find(column => column.propertyName === 'headers')?.type).toBe('jsonb');
	expect(signin.relations.map(relation => [
		relation.propertyName, relation.inverseEntityMetadata.tableName, relation.onDelete,
	])).toEqual([['user', 'user', 'CASCADE']]);
	expect(source.entityMetadatas).toHaveLength(72);
	const systemWebhook = source.getMetadata(MiSystemWebhook);
	expect(systemWebhook.tableName).toBe('system_webhook');
	expect(systemWebhook.columns.find(column => column.propertyName === 'on')).toMatchObject({ isArray: true, length: '128' });
	expect(source.getMetadata('MiWebhook').tableName).toBe('webhook');
	expect(source.getMetadata('MiWebhook').relations.find(value => value.propertyName === 'user')?.inverseEntityMetadata.tableName).toBe('user');
	for (const [model, table, relation] of [['MiMuting', 'muting', 'muter'], ['MiRenoteMuting', 'renote_muting', 'mutee'], ['MiNoteThreadMuting', 'note_thread_muting', 'user'], ['MiUserListMembership', 'user_list_membership', 'user']] as const) {
		expect(source.getMetadata(model).tableName).toBe(table);
		expect(source.getMetadata(model).relations.find(value => value.propertyName === relation)?.inverseEntityMetadata.tableName).toBe('user');
	}
	expect(source.getMetadata('MiUserListMembership').relations.find(value => value.propertyName === 'userList')?.inverseEntityMetadata.tableName).toBe('user_list');
	expect(source.getMetadata('MiChannelMuting').tableName).toBe('channel_muting');
	expect(source.getMetadata('MiChannelMuting').relations.find(value => value.propertyName === 'channel')?.inverseEntityMetadata.tableName).toBe('channel');
	expect(source.getMetadata('MiChannelFollowing').tableName).toBe('channel_following');
	expect(source.getMetadata('MiChannelFollowing').relations.find(value => value.propertyName === 'followee')?.inverseEntityMetadata.tableName).toBe('channel');
	expect(source.getMetadata('MiBlocking').tableName).toBe('blocking');
	expect(source.getMetadata('MiUserProfile').tableName).toBe('user_profile');
	const securityKey = source.getMetadata('MiUserSecurityKey');
	expect(securityKey.tableName).toBe('user_security_key');
	expect(securityKey.relations.find(value => value.propertyName === 'user')?.inverseEntityMetadata.tableName).toBe('user');
	expect(source.getMetadata('MiSystemAccount').tableName).toBe('system_account');
	expect(source.getMetadata('MiUserKeypair').tableName).toBe('user_keypair');
	expect(source.getMetadata('MiUserPublickey').tableName).toBe('user_publickey');
	expect(source.getMetadata('MiUsedUsername').tableName).toBe('used_username');
	expect(source.getMetadata('MiFlash').tableName).toBe('flash');
	expect(source.getMetadata('MiFlashLike').relations.find(value => value.propertyName === 'flash')?.inverseEntityMetadata.tableName).toBe('flash');
	expect(source.getMetadata('MiFollowRequest').tableName).toBe('follow_request');
	for (const relation of ['follower', 'followee']) {
		expect(source.getMetadata('MiFollowRequest').relations.find(value => value.propertyName === relation)?.inverseEntityMetadata.tableName).toBe('user');
	}
});
