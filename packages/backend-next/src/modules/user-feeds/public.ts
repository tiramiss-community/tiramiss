/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { Feed } from 'feed';
import { parse } from 'mfm-js';
import { avatarImageUrl } from '../avatar-images/public.js';
import { toHtml } from '../mfm/public.js';
import { hiddenByTime } from '../note/visibility.js';

export interface FeedUser {
	id: string; username: string; name: string | null; host: string | null;
	avatarId: string | null; avatarUrl: string | null;
	notesCount: number; followingCount: number; followersCount: number;
	makeNotesHiddenBefore: number | null; makeNotesFollowersOnlyBefore: number | null;
}
export interface FeedFacts {
	user: FeedUser;
	profile: { description: string | null; followingVisibility: string; followersVisibility: string };
	notes: { id: string; text: string | null; cw: string | null; mentionedRemoteUsers: string; createdAt: number; image?: string }[];
}
export interface UserFeedReader {
	user(usernameLower: string, host: string | null): Promise<FeedUser | null>;
	facts(user: FeedUser, proxyRemoteFiles: boolean, now: number): Promise<FeedFacts>;
}

export function buildUserFeed({ user, profile, notes: candidates }: FeedFacts, options: { url: string; iconUrl: string | null; now: number }, format: 'atom' | 'rss' | 'json') {
	const author = { link: `${options.url}/@${user.username}`, name: user.name ?? user.username };
	const notes = candidates.filter(note => !hiddenByTime(user.makeNotesHiddenBefore, note.createdAt, options.now)
		&& !hiddenByTime(user.makeNotesFollowersOnlyBefore, note.createdAt, options.now));
	const feed = new Feed({
		id: author.link,
		title: `${author.name} (@${user.username}@${new URL(options.url).host})`,
		updated: notes.length ? new Date(notes[0].createdAt) : undefined,
		generator: 'Misskey',
		description: `${user.notesCount} Notes, ${profile.followingVisibility === 'public' ? user.followingCount : '?'} Following, ${profile.followersVisibility === 'public' ? user.followersCount : '?'} Followers${profile.description ? ` · ${profile.description}` : ''}`,
		link: author.link,
		image: avatarImageUrl(user, options.url, options.iconUrl),
		feedLinks: { json: `${author.link}.json`, atom: `${author.link}.atom` },
		author,
		copyright: user.name ?? user.username,
	});
	for (const note of notes) {
		feed.addItem({
			title: `New note by ${author.name}`,
			link: `${options.url}/notes/${note.id}`,
			date: new Date(note.createdAt),
			description: note.cw ?? undefined,
			content: note.text ? toHtml(parse(note.text), { selfUrl: options.url, mentionedRemoteUsers: JSON.parse(note.mentionedRemoteUsers) }) : undefined,
			image: note.image,
		});
	}
	return format === 'atom' ? feed.atom1() : format === 'rss' ? feed.rss2() : feed.json1();
}

export { renderUserFeedError } from './error-page.js';
