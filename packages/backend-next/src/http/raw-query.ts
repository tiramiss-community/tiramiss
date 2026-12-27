/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/**
 * 生のクエリ文字列を、本家が使うFastify（fast-querystring）と同じ結果で読む。
 * 1回だけのキーは文字列、重複したキーは出た順の配列になる。`a[]`のような名前は展開しない。
 */
export function readRawQuery(url: string): Partial<Record<string, string | string[]>> {
	// `__proto__`などの名前のキーも、ただの項目として持つ。
	const query: Partial<Record<string, string | string[]>> = Object.create(null);
	const start = url.indexOf('?');
	if (start === -1) {
		return query;
	}

	for (const pair of url.slice(start + 1).split('&')) {
		if (pair === '') {
			continue;
		}
		const equals = pair.indexOf('=');
		const key = decodeComponent(equals === -1 ? pair : pair.slice(0, equals));
		const value = decodeComponent(equals === -1 ? '' : pair.slice(equals + 1));
		const previous = query[key];
		if (previous === undefined) {
			query[key] = value;
		} else if (Array.isArray(previous)) {
			previous.push(value);
		} else {
			query[key] = [previous, value];
		}
	}
	return query;
}

function decodeComponent(raw: string): string {
	const value = raw.replace(/\+/g, ' ');
	try {
		return decodeURIComponent(value);
	} catch {
		// fast-querystringは、不正な`%`やUTF-8を1つでも含む部分を、全体を復号しないまま残す。
		return value;
	}
}
