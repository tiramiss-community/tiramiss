/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
export interface Account {
	username: string;
	host: string | null;
}
export interface ResolvedUser extends Account {
	id: string;
	uri: string | null;
}
export interface RemoteUserFacts extends ResolvedUser {
	tags: readonly string[];
	lastFetchedAtMs: number | null;
	isDeleted: boolean;
	movedToUri?: string | null;
}
