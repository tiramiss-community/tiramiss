/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import type { Redis } from 'ioredis';

// メソッドを削った型にすると、接続を引数に取る platform の関数へ渡せなくなるため、別名のままにする。
export type RedisConnection = Redis;
