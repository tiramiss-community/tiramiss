/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
export interface ServerStatsSample {
	cpu: number;
	mem: { used: number; active: number };
	net: { rx: number; tx: number };
	fs: { r: number; w: number };
}

export interface ServerStatsReader {
	subscribe(listener: (sample: ServerStatsSample) => void): () => void;
	readLog(length: unknown): readonly ServerStatsSample[] | undefined;
}
