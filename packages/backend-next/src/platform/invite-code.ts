/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { randomBytes } from 'node:crypto';
const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export function generateInviteCode(now: number): string {
	const random = Array.from({ length: 8 }, () => {
		const index = Math.min(chars.length - 1, Math.floor(randomBytes(1).readUInt8(0) / 0xFF * chars.length));
		return chars[index];
	}).join('');
	const suffix: string[] = [];
	let minutes = Math.floor(now / 60000);
	while (true) {
		suffix.push(chars[minutes % chars.length]);
		minutes = Math.floor(minutes / chars.length);
		if (!minutes) {
			break;
		}
	}
	return random + suffix.reverse().join('');
}
