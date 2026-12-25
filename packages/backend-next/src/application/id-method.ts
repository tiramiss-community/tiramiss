/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

export const idMethods = ['aid', 'aidx', 'meid', 'meidg', 'ulid', 'objectid'] as const;
export type IdMethod = typeof idMethods[number];
