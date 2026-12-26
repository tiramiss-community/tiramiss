/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import ipaddr from 'ipaddr.js';

export type AllowedNetwork = [ipaddr.IPv4 | ipaddr.IPv6, number];

/** 不正な CIDR があれば、その文字列を添えて例外を投げる。 */
export function parseAllowedPrivateNetworks(networks: readonly string[]): AllowedNetwork[] {
	return networks.map(network => ipaddr.parseCIDR(network));
}
