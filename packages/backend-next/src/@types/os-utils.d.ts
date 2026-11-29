/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
declare module 'os-utils' {
	export function cpuUsage(callback: (usage: number) => void): void;
}
