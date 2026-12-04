/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
export function renderBrowserToolPage(page: 'bios' | 'cli', version: string): string {
	const escapedVersion = version.replace(/[&<"']/g, character => ({ '&': '&amp;', '<': '&lt;', '"': '&#34;', "'": '&#39;' })[character]!);
	if (page === 'bios') {
		return `<!DOCTYPE html><html><head><meta charset="UTF-8"/><meta name="application-name" content="Misskey"/><title>Misskey Repair Tool</title><link rel="stylesheet" href="/static-assets/misc/bios.css"/></head><body><header><h1>Misskey Repair Tool ${escapedVersion}</h1></header><main><div class="tabs"><button id="ls">edit local storage</button></div><div id="content"></div></main><script src="/static-assets/misc/bios.js"></script></body></html>`;
	}
	return `<!DOCTYPE html><html><head><meta charset="UTF-8"/><meta name="application-name" content="Misskey"/><title>Misskey CLI Tool</title><link rel="stylesheet" href="/static-assets/misc/cli.css"/></head><body><header><h1>Misskey CLI ${escapedVersion}</h1></header><main><div id="form"><textarea id="text"></textarea><button id="submit">Submit</button></div><div id="tl"></div></main><script src="/static-assets/misc/cli.js"></script></body></html>`;
}
