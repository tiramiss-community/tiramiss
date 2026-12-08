/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import ts from 'typescript';
export const channelMuteSourceHashes: Record<string, string> = {
	"ChannelMutingService": "b2dd58cabafb232a614564015f96b27c70c95b0300734c587aa58644c9a0563a",
	"cache": "99ea27bbf1287bbc6b2fc08fb7ce083395f30cdca7d6f5d9aca6048d5d9ef95c",
	"create": "86acb97fd9c0051a1078551b41628eb2e7f12e6af3c03681092fdc41b6e5e163",
	"delete": "12fef621d839286a7101d8cfc265f25c4f78ef8d592561e92a66777ef1727052"
};
export function channelMuteSource(name: string) {
	const text = readFileSync(new URL(`../fixtures/channel-mute/${name}.ts.txt`, import.meta.url), 'utf8');
	if (createHash('sha256').update(text).digest('hex') !== channelMuteSourceHashes[name]) {
		throw new Error(`Pinned channel mute source drift: ${name}`);
	}
	return ts.createSourceFile(`${name}.ts`, text, ts.ScriptTarget.Latest, true);
}
export function compileChannelMuteSource(expression: string, bindings: Record<string, unknown> = {}, receiver?: object) {
	const text = ts.transpileModule(`(${expression})`, { compilerOptions: { target: ts.ScriptTarget.ES2022, alwaysStrict: false } }).outputText.replace(/;\s*$/, '');
	return new Function(...Object.keys(bindings), `return ${text}`).apply(receiver, Object.values(bindings));
}
export function channelMuteEndpoint(operation: 'create' | 'delete', receiver: object, now: number) {
	const file = channelMuteSource(operation);
	let callback: ts.Expression | undefined;

	function visit(node: ts.Node) {
		if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword) {
			callback = node.arguments[2];
		}
		ts.forEachChild(node, visit);
	}

	visit(file);
	const meta = file.statements.filter(ts.isVariableStatement).flatMap(node => node.declarationList.declarations).find(node => node.name.getText() === 'meta')!.initializer!;
	class ApiError extends Error {
		constructor(body: {
			code: string;
			id: string;
			message: string;
		}) {
			super(body.message);
			Object.assign(this, body);
		}
	}
	const FixedDate = class extends Date {
		static now() {
			return now;
		}
	};
	return compileChannelMuteSource(callback!.getText(), { meta: compileChannelMuteSource(meta.getText()), ApiError, Date: FixedDate }, receiver) as (params: object, actor: {
		id: string;
	}) => Promise<void>;
}
/** Literal cache classes; only Redis connection, clock and decorator are supplied by the harness. */
export function createPinnedChannelCache(redis: unknown, read: (id: string) => Promise<Set<string>>, clock: () => number) {
	const file = channelMuteSource('cache');
	const FixedDate = class extends Date {
		static now() {
			return clock();
		}
	};

	function load(name: string, bindings: Record<string, unknown>) {
		const declaration = file.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === name)!;
		const code = ts.transpileModule(declaration.getText().replace(/^export /, ''), { compilerOptions: { target: ts.ScriptTarget.ES2022, experimentalDecorators: true } }).outputText;
		return new Function(...Object.keys(bindings), `${code}; return ${name};`)(...Object.values(bindings));
	}

	const bindThis = (_target: unknown, _key: unknown, descriptor: PropertyDescriptor) => descriptor;
	const MemoryKVCache = load('MemoryKVCache', { bindThis, Date: FixedDate });
	const RedisKVCache = load('RedisKVCache', { bindThis, MemoryKVCache });
	return new RedisKVCache(redis, 'channelMutingChannels', {
		lifetime: 1800000, memoryCacheLifetime: 60000, fetcher: read,
		toRedisConverter: (value: Set<string>) => JSON.stringify([...value]),
		fromRedisConverter: (value: string) => new Set(JSON.parse(value)),
	}) as {
		get(id: string): Promise<Set<string> | undefined>;
		fetch(id: string): Promise<Set<string>>;
		refresh(id: string): Promise<void>;
		delete(id: string): Promise<void>;
		dispose(): void;
	};
}
export function createPinnedChannelMuteService(repository: unknown, cache: unknown, now: number, bindings: Record<string, unknown>) {
	const file = channelMuteSource('ChannelMutingService');
	const declaration = file.statements.find(ts.isClassDeclaration)!;
	const FixedDate = class extends Date {
		constructor(value?: string | number) {
			super(value ?? now);
		}
	};
	const receiver: Record<string, unknown> = { channelMutingRepository: repository, mutingChannelsCache: cache };
	for (const name of ['findExpiredMutings', 'eraseExpiredMutings']) {
		const method = declaration.members.find(node => node.name?.getText() === name) as ts.MethodDeclaration;
		receiver[name] = compileChannelMuteSource(`async function(${method.parameters.map(node => node.getText()).join(',')}) ${method.body!.getText()}`, { Date: FixedDate, ...bindings }).bind(receiver);
	}
	return receiver as unknown as {
		eraseExpiredMutings(): Promise<void>;
	};
}
