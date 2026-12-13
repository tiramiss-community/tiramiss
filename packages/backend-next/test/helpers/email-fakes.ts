/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import dns from 'node:dns';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { connect, createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSecureContext, createServer as createTlsServer, getCACertificates, setDefaultCACertificates, TLSSocket } from 'node:tls';
import type { Server as NetServer, Socket } from 'node:net';

export const fixtureUrl = 'http://example.test';
export const fixtureEmail = {
	to: 'recipient@example.test',
	subject: 'A<&" title',
	html: '<p><strong>hello</strong><script>remove-me</script><a href="javascript:void(0)">link</a></p>',
	text: 'Plain fallback.',
};

export interface ValidationCase {
	id: string;
	input: { emailAddress?: unknown };
	provider?: 'verify' | 'true' | 'both' | 'fallback';
	settings?: Record<string, boolean | string | null | string[]>;
	response?: { status?: number; json?: unknown; invalidJson?: boolean; disconnect?: boolean };
}

export interface SmtpCase {
	id: string;
	tls?: 'starttls' | 'implicit';
	auth?: boolean;
	emptyUser?: boolean;
	proxy?: 'connect' | 'socks';
	disabled?: boolean;
	rejectRecipient?: boolean;
	name?: string;
	logo?: string;
	icon?: string;
}

export function validationSettings(test: ValidationCase, origin: string) {
	return {
		enableActiveEmailValidation: test.provider !== undefined,
		enableVerifymailApi: test.provider === 'verify' || test.provider === 'both',
		verifymailAuthKey: 'fixture-verify',
		enableTruemailApi: test.provider === 'true' || test.provider === 'both',
		truemailInstance: `${origin}/truemail`,
		truemailAuthKey: 'fixture-true',
		bannedEmailDomains: ['blocked.test', 'UPPER.test'],
		...test.settings,
	};
}

export function validationRequest(url: string, method: string | undefined, headers: Record<string, string> | undefined, allowLocal: boolean | undefined) {
	const parsed = new URL(url);
	return {
		destination: parsed.hostname === 'verifymail.io' ? parsed.origin : 'local-validator',
		path: parsed.pathname + parsed.search,
		method,
		headers,
		allowLocal: allowLocal ?? false,
	};
}

export function installFixtureDns() {
	const original = dns.resolveMx;
	const domains: string[] = [];
	const resolve: (domain: string, callback: Parameters<typeof dns.resolveMx>[1]) => void = (domain, callback) => {
		domains.push(domain);
		const addresses = domain.endsWith('.invalid') ? [] : [{ exchange: 'mail.fixture.test', priority: 10 }];
		queueMicrotask(() => callback(null, addresses));
	};
	dns.resolveMx = Object.assign(resolve, { __promisify__: original.__promisify__ });
	return {
		domains,
		restore() {
			dns.resolveMx = original;
		},
	};
}

async function listen(server: NetServer) {
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	return (server.address() as { port: number }).port;
}

function close(server: NetServer): Promise<void> {
	return new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

export async function fakeValidator() {
	let response: ValidationCase['response'];
	const requests: unknown[] = [];
	const server = createHttpServer((request, reply) => {
		requests.push({
			path: request.url,
			method: request.method,
			accept: request.headers.accept,
			contentType: request.headers['content-type'],
			authorization: request.headers.authorization ?? null,
		});
		if (response?.disconnect) {
			request.socket.destroy();
			return;
		}
		reply.writeHead(response?.status ?? 200, { 'Content-Type': 'application/json' });
		reply.end(response?.invalidJson ? '{' : JSON.stringify(response?.json ?? {}));
	});
	const origin = `http://127.0.0.1:${await listen(server)}`;
	return {
		origin, requests,
		reset(result: ValidationCase['response']) {
			requests.length = 0;
			response = result;
		},
		close: () => close(server),
	};
}

export function fixtureCertificate() {
	const directory = mkdtempSync(join(tmpdir(), 'account-email-tls-'));
	const keyPath = join(directory, 'key.pem');
	const certPath = join(directory, 'cert.pem');
	const authorities = getCACertificates('default');
	try {
		execFileSync('openssl', [
			'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
			'-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-keyout', keyPath, '-out', certPath,
		], { stdio: 'ignore' });
		const key = readFileSync(keyPath);
		const cert = readFileSync(certPath, 'utf8');
		setDefaultCACertificates([...authorities, cert]);
		return { key, cert, restore: () => setDefaultCACertificates(authorities) };
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}

function mimePart(data: string, part: 'plain' | 'html') {
	const match = data.match(new RegExp(`Content-Type: text/${part}[^\\n]*\\n(?:[^\\n]+\\n)*?\\n([\\s\\S]*?)\\n--`, 'i'));
	if (!match) {
		throw new Error(`Missing ${part} MIME part`);
	}
	return match[1].replace(/=\n/g, '').replace(/=([A-F0-9]{2})/g, (_, value: string) => String.fromCharCode(parseInt(value, 16)));
}

export async function fakeSmtp(test: SmtpCase, certificate: { key: Buffer; cert: string }) {
	const secureContext = createSecureContext(certificate);
	const sockets = new Set<Socket>();
	const events: unknown[] = [];
	const server = test.tls === 'implicit' ? createTlsServer(certificate, socket => greet(socket, true)) : createNetServer(socket => greet(socket, false));
	server.on('connection', socket => {
		sockets.add(socket);
		socket.on('close', () => sockets.delete(socket));
		socket.on('error', () => {});
	});

	function greet(socket: Socket, secure: boolean) {
		events.push({ connection: secure ? 'tls' : 'clear' });
		socket.write('220 localhost fixture SMTP\r\n');
		readCommands(socket, secure);
	}

	function readCommands(socket: Socket, secure: boolean) {
		let buffer = '';
		let lines: string[] | undefined;
		socket.on('error', () => {});
		socket.on('data', receive);

		function receive(chunk: Buffer) {
			buffer += chunk.toString();
			while (buffer.includes('\r\n')) {
				const end = buffer.indexOf('\r\n');
				const line = buffer.slice(0, end);
				buffer = buffer.slice(end + 2);
				if (lines !== undefined) {
					if (line !== '.') {
						lines.push(line.replace(/^\.\./, '.'));
						continue;
					}
					const data = lines.join('\n');
					const html = mimePart(data, 'html');
					const headers = data.slice(0, data.indexOf('\n\n')).split('\n');
					events.push({
						from: headers.find(header => header.startsWith('From:')),
						to: headers.find(header => header.startsWith('To:')),
						subject: headers.find(header => header.startsWith('Subject:')),
						text: mimePart(data, 'plain'),
						htmlSha256: createHash('sha256').update(html).digest('hex'),
						sanitized: html.includes('<strong>hello</strong><a') && !html.includes('remove-me') && !html.includes('javascript:'),
					});
					lines = undefined;
					socket.write('250 Message accepted\r\n');
				} else if (line.startsWith('EHLO ')) {
					const capabilities = [];
					if (test.tls === 'starttls' && !secure) {
						capabilities.push('STARTTLS');
					}
					if (test.auth) {
						capabilities.push('AUTH PLAIN');
					}
					socket.write(['250-localhost', ...capabilities.map(capability => `250-${capability}`), '250 OK', ''].join('\r\n'));
				} else if (line === 'STARTTLS') {
					events.push({ starttls: true });
					socket.off('data', receive);
					socket.write('220 Begin TLS\r\n');
					readCommands(new TLSSocket(socket, { isServer: true, secureContext }), true);
					return;
				} else if (line.startsWith('AUTH PLAIN ')) {
					events.push({ authentication: Buffer.from(line.slice(11), 'base64').toString().split('\0').slice(1), secure });
					socket.write('235 Authentication successful\r\n');
				} else if (line.startsWith('MAIL FROM:') || line.startsWith('RCPT TO:')) {
					events.push(line);
					const badRecipient = line.startsWith('RCPT TO:') && test.rejectRecipient;
					socket.write(badRecipient ? '550 Invalid recipient\r\n' : '250 OK\r\n');
				} else if (line === 'DATA') {
					lines = [];
					socket.write('354 Content follows\r\n');
				} else if (line === 'QUIT') {
					socket.end('221 Bye\r\n');
				} else {
					socket.write('500 Unknown command\r\n');
				}
			}
		}
	}

	const port = await listen(server);
	const tunnels = new Set<Socket>();
	let proxyUrl: string | undefined;
	let proxy: ReturnType<typeof createHttpServer> | undefined;
	if (test.proxy === 'connect') {
		proxy = createHttpServer();
		proxy.on('connect', (request, socket, head) => {
			tunnels.add(socket as Socket);
			socket.on('close', () => tunnels.delete(socket as Socket));
			events.push({ proxy: request.url === `127.0.0.1:${port}` ? 'CONNECT' : request.url });
			socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
			// Keep the proxy handshake and the simulated upstream greeting in separate writes.
			setTimeout(() => {
				const target = connect(port, '127.0.0.1', () => {
					target.write(head);
					target.pipe(socket);
					socket.pipe(target);
				});
				socket.on('close', () => target.destroy());
				target.on('close', () => socket.destroy());
			}, 25);
		});
		proxyUrl = `http://127.0.0.1:${await listen(proxy)}`;
	} else if (test.proxy === 'socks') {
		proxyUrl = `socks5://127.0.0.1:${port}`;
	}
	return {
		settings: {
			enableEmail: !test.disabled,
			email: 'sender@example.test',
			name: test.name ?? null,
			logoImageUrl: test.logo ?? null,
			iconUrl: test.icon ?? null,
			smtpHost: '127.0.0.1',
			smtpPort: port,
			smtpSecure: test.tls === 'implicit',
			smtpUser: test.auth ? 'fixture-user' : test.emptyUser ? '' : null,
			smtpPass: 'fixture-password',
		},
		proxyUrl,
		events,
		async close() {
			for (const socket of sockets) {
				socket.destroy();
			}
			await close(server);
			if (proxy) {
				for (const tunnel of tunnels) {
					tunnel.destroy();
				}
				await close(proxy);
			}
		},
	};
}

export async function observeDelivery(deliver: () => Promise<void>) {
	try {
		await deliver();
		return { result: 'fulfilled' };
	} catch (error) {
		if (!(error instanceof Error)) {
			throw error;
		}
		const failure = error as Error & { code?: string; command?: string; responseCode?: number };
		return { result: 'rejected', code: failure.code, command: failure.command, responseCode: failure.responseCode };
	}
}
