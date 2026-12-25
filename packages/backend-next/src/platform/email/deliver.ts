/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createTransport } from 'nodemailer';
import juice from 'juice';
import sanitizeHtml from 'sanitize-html';
import { escapeHtml } from '../../modules/mfm/public.js';
import type { EmailDeliverySettings } from '../../modules/account-email/public.js';
import type { Logger } from '../../application/logger.js';

function renderEmailHtml(url: string, settings: EmailDeliverySettings, subject: string, html: string): string {
	const host = new URL(url).host;
	const iconUrl = `${url}/static-assets/mi-white.png`;
	const emailSettingUrl = `${url}/settings/email`;
	const sanitizedHtml = sanitizeHtml(html);

	return juice(`<!doctype html>
<html>
	<head>
		<meta charset="utf-8">
		<title>${ escapeHtml(subject) }</title>
		<style>
			html {
				background: #eee;
			}

			body {
				padding: 16px;
				margin: 0;
				font-family: sans-serif;
				font-size: 14px;
			}

			a {
				text-decoration: none;
				color: #86b300;
			}
			a:hover {
				text-decoration: underline;
			}

			main {
				max-width: 500px;
				margin: 0 auto;
				background: #fff;
				color: #555;
			}
				main > header {
					padding: 32px;
					background: #86b300;
				}
					main > header > img {
						max-width: 128px;
						max-height: 28px;
						vertical-align: bottom;
					}
				main > article {
					padding: 32px;
				}
					main > article > h1 {
						margin: 0 0 1em 0;
					}
				main > footer {
					padding: 32px;
					border-top: solid 1px #eee;
				}

			nav {
				box-sizing: border-box;
				max-width: 500px;
				margin: 16px auto 0 auto;
				padding: 0 32px;
			}
				nav > a {
					color: #888;
				}
		</style>
	</head>
	<body>
		<main>
			<header>
				<img src="${ escapeHtml(settings.logoImageUrl ?? settings.iconUrl ?? iconUrl) }"/>
			</header>
			<article>
				<h1>${ escapeHtml(subject) }</h1>
				<div>${ sanitizedHtml }</div>
			</article>
			<footer>
				<a href="${ escapeHtml(emailSettingUrl) }">Email setting</a>
			</footer>
		</main>
		<nav>
			<a href="${ escapeHtml(url) }">${ escapeHtml(host) }</a>
		</nav>
	</body>
</html>`);
}

export function createSmtpDelivery(config: { url: string; proxySmtp?: string }, logger: Logger) {
	return async (settings: EmailDeliverySettings, to: string, subject: string, html: string, text: string): Promise<void> => {
		const smtpUser = settings.smtpUser || undefined;
		const transporter = createTransport({
			host: settings.smtpHost ?? undefined,
			port: settings.smtpPort ?? undefined,
			secure: settings.smtpSecure,
			ignoreTLS: smtpUser === undefined,
			proxy: config.proxySmtp,
			auth: smtpUser === undefined ? undefined : { user: smtpUser, pass: settings.smtpPass ?? undefined },
		});
		const htmlContent = renderEmailHtml(config.url, settings, subject, html);

		try {
			const from = settings.name ? { name: settings.name, address: settings.email! } : settings.email!;
			const info = await transporter.sendMail({ from, to, subject, text, html: htmlContent });
			logger.info('email.sent', { messageId: info.messageId });
		} catch (error) {
			logger.error('email.delivery-failed');
			throw error;
		}
	};
}
