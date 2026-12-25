/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repository = fileURLToPath(new URL('..', import.meta.url));
const baselineFile = 'scripts/contract-baseline.txt';
const kept = 'packages/backend-next/src/kept.ts';
const moved = 'packages/backend-next/src/moved.ts';
const added = 'packages/backend-next/src/added.ts';
const dependency = 'packages/backend-next/node_modules/dep/index.js';
const pinned = [kept, 'pnpm-lock.yaml', 'docs/backend-next/upstream-findings/README.md', 'docs/superpowers/specs/design.md'];

// Git hooks export GIT_DIR and the like, which would point the temporary repository's commands at the real one.
const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('GIT_')));

let temporary;
let root;
let baseline;

function write(path, content) {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), content);
}

function git(...args) {
	return execFileSync('git', ['-c', 'user.name=baseline', '-c', 'user.email=baseline@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, env: environment, encoding: 'utf8', input: '' }).trim();
}

/** Runs `body` in a process that loaded the pinned reads, and returns the value it returns. */
function run(body, { cwd = root, args = [], env = {} } = {}) {
	const script = join(root, 'scripts/probe.mjs');
	writeFileSync(script, `import './contract-baseline-fs.mjs';
import fs, { existsSync, openSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
const args = process.argv.slice(2);
const describe = value => Buffer.isBuffer(value) ? { buffer: value.toString() } : { string: value };
const result = await (async () => { ${body} })();
process.stdout.write(JSON.stringify(result));
`);
	return spawnSync(process.execPath, [script, ...args], { cwd, env: { ...environment, ...env }, encoding: 'utf8' });
}

function result(body, options) {
	const child = run(body, options);
	assert.equal(child.status, 0, child.stderr);
	return JSON.parse(child.stdout);
}

function failure(baselineText) {
	write(baselineFile, baselineText);
	try {
		const child = run('return readFileSync(args[0], "utf8");', { args: [join(root, kept)] });
		assert.notEqual(child.status, 0);
		assert.equal(child.stdout, '');
		return child.stderr;
	} finally {
		write(baselineFile, `${baseline}\n`);
	}
}

before(() => {
	temporary = realpathSync(mkdtempSync(join(tmpdir(), 'contract-baseline-')));
	root = join(temporary, 'repository');
	mkdirSync(root);
	git('init', '--quiet');
	const files = [
		[kept, 'old kept', 'new kept'],
		[moved, 'old moved', null],
		[added, null, 'new added'],
		[dependency, 'old dep', 'new dep'],
		['pnpm-lock.yaml', 'old lock', 'new lock'],
		['docs/backend-next/upstream-findings/README.md', 'old findings', 'new findings'],
		['docs/superpowers/specs/design.md', 'old design', 'new design'],
		['docs/note.md', 'old note', 'new note'],
	];
	for (const [path, old] of files) if (old !== null) write(path, old);
	// --force: a global ignore file may exclude node_modules.
	git('add', '--all', '--force');
	git('commit', '--quiet', '--no-verify', '--message', 'baseline');
	baseline = git('rev-parse', 'HEAD');
	for (const [path, , current] of files) {
		if (current === null) rmSync(join(root, path));
		else write(path, current);
	}
	write(baselineFile, `${baseline}\n`);
	copyFileSync(new URL('./contract-baseline-fs.mjs', import.meta.url), join(root, 'scripts/contract-baseline-fs.mjs'));
	writeFileSync(join(temporary, 'outside.txt'), 'outside');
});

after(() => {
	if (temporary) rmSync(temporary, { recursive: true, force: true });
});

test('pinned files read as the baseline', () => {
	assert.deepEqual(result('return args.map(path => readFileSync(path, "utf8"));', { args: pinned }), ['old kept', 'old lock', 'old findings', 'old design']);
});

test('files removed from the working tree stay readable', () => {
	assert.deepEqual(result('return [readFileSync(args[0], "utf8"), existsSync(args[0])];', { args: [moved] }), ['old moved', true]);
});

test('files absent from the baseline read from the working tree', () => {
	assert.deepEqual(result('return [readFileSync(args[0], "utf8"), existsSync(args[0]), existsSync(args[1])];', { args: [added, `${added}.missing`] }), ['new added', true, false]);
});

test('paths outside the pinned scope are untouched', () => {
	assert.deepEqual(result('return args.map(path => readFileSync(path, "utf8"));', { args: ['docs/note.md', dependency, join(temporary, 'outside.txt')] }), ['new note', 'new dep', 'outside']);
});

test('every way of naming a path is pinned', () => {
	const absolute = join(root, kept);
	const values = result(`return [args[0], 'src/kept.ts', new URL(args[1]), args[1], Buffer.from(args[0])].map(path => readFileSync(path, 'utf8'));`, {
		cwd: join(root, 'packages/backend-next'),
		args: [absolute, pathToFileURL(absolute).href],
	});
	assert.deepEqual(values, Array(5).fill('old kept'));
});

test('return types follow the encoding option', () => {
	const values = result(`const values = [];
for (const read of [readFileSync, fs.readFileSync, readFile, fs.promises.readFile]) {
	for (const options of [[], ['utf8'], [{ encoding: 'utf8' }]]) values.push(describe(await read(args[0], ...options)));
}
return values;`, { args: [kept] });
	assert.deepEqual(values, Array(4).fill([{ buffer: 'old kept' }, { string: 'old kept' }, { string: 'old kept' }]).flat());
});

test('file descriptors pass through', () => {
	assert.equal(result('return readFileSync(openSync(args[0], "r"), "utf8");', { args: [kept] }), 'new kept');
});

test('replacement objects do not change the baseline', () => {
	const read = () => result('return readFileSync(args[0], "utf8");', { args: [kept] });
	const keptBlob = git('rev-parse', `${baseline}:${kept}`);
	const otherBlob = git('rev-parse', `${baseline}:${moved}`);
	const emptyTree = git('hash-object', '-t', 'tree', '-w', '--stdin');
	const otherCommit = git('commit-tree', emptyTree, '-m', 'replacement');
	for (const [object, replacement] of [[baseline, otherCommit], [keptBlob, otherBlob]]) {
		git('replace', object, replacement);
		try {
			assert.equal(read(), 'old kept');
		} finally {
			git('replace', '--delete', object);
		}
	}
});

test('inherited git variables do not change the baseline', () => {
	const env = { GIT_DIR: join(root, '.git'), GIT_WORK_TREE: temporary };
	assert.equal(result('return readFileSync(args[0], "utf8");', { args: [kept], env }), 'old kept');
});

test('a baseline without pinned files is an error', () => {
	const emptyCommit = git('commit-tree', git('hash-object', '-t', 'tree', '-w', '--stdin'), '-m', 'empty');
	const stderr = failure(`${emptyCommit}\n`);
	assert.match(stderr, /Contract baseline [a-f0-9]{40} has no pinned files/);
	assert.ok(stderr.includes(emptyCommit));
});

test('a missing baseline commit is an error', () => {
	const missing = '0123456789abcdef0123456789abcdef01234567';
	const stderr = failure(`${missing}\n`);
	assert.match(stderr, /Contract baseline/);
	assert.ok(stderr.includes(missing));
});

test('a malformed baseline is an error', () => {
	assert.match(failure('develop\n'), /Invalid contract baseline/);
});

test('the repository baseline is an ancestor of HEAD', () => {
	const text = readFileSync(new URL('./contract-baseline.txt', import.meta.url), 'utf8');
	assert.match(text, /^[a-f0-9]{40}\n$/);
	const child = spawnSync('git', ['--no-replace-objects', 'merge-base', '--is-ancestor', text.trim(), 'HEAD'], { cwd: repository, env: environment, encoding: 'utf8' });
	assert.equal(child.status, 0, child.stderr);
});
