/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/*
 * Compatibility evidence records the content of files as they were when it was measured (#785).
 * Importing this module makes file reads in the current process return the pinned files as of the
 * commit in contract-baseline.txt, so that backend-next and its documents can be edited and moved
 * without touching the evidence.
 *
 * - Files that do not exist in the baseline commit are read from the working tree.
 * - Only fs.readFileSync, fs.existsSync and fs.promises.readFile are covered. `import` is not.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const pinnedDirectories = ['packages/backend-next', 'docs/backend-next', 'docs/superpowers/specs'];
const pinnedFiles = ['pnpm-lock.yaml'];
const maxBuffer = 1 << 28;
// Inherited variables such as GIT_DIR and GIT_WORK_TREE would make git look at another repository or directory.
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('GIT_')));

const originalReadFileSync = fs.readFileSync;
const originalExistsSync = fs.existsSync;
const originalReadFile = fs.promises.readFile;

const baseline = originalReadFileSync(new URL('./contract-baseline.txt', import.meta.url), 'utf8').trim();
if (!/^[a-f0-9]{40}$/.test(baseline)) throw new Error(`Invalid contract baseline: ${baseline}`);

let blobIds;
const contents = new Map();

function listBaseline() {
	if (blobIds) return blobIds;
	let output;
	try {
		output = execFileSync('git', ['--no-replace-objects', 'ls-tree', '-r', '-z', baseline, '--', ...pinnedDirectories, ...pinnedFiles], { cwd: root, env, encoding: 'utf8', maxBuffer, stdio: ['ignore', 'pipe', 'pipe'] });
	} catch (cause) {
		throw new Error(`Contract baseline ${baseline} is not in this clone. Fetch the full history (CI uses fetch-depth: 0).`, { cause });
	}
	const entries = new Map();
	for (const line of output.split('\0')) {
		const match = /^(?:100644|100755) blob ([a-f0-9]+)\t(.+)$/s.exec(line);
		if (match) entries.set(match[2], match[1]);
	}
	// Reading everything from the working tree instead would hide the problem.
	if (entries.size === 0) throw new Error(`Contract baseline ${baseline} has no pinned files as seen from ${root}. Check the commit ID and that this directory is the repository root.`);
	blobIds = entries;
	return blobIds;
}

function toFilePath(target) {
	if (target instanceof URL) return fileURLToPath(target);
	if (Buffer.isBuffer(target)) return target.toString();
	if (typeof target !== 'string') return undefined; // File descriptors and file handles
	return target.startsWith('file:') ? fileURLToPath(target) : target;
}

function findBlob(target) {
	const filePath = toFilePath(target);
	if (filePath === undefined) return undefined;
	const path = relative(root, resolve(filePath)).split(sep).join('/');
	const pinned = pinnedFiles.includes(path) || pinnedDirectories.some(directory => path.startsWith(`${directory}/`));
	if (!pinned || path.includes('/node_modules/')) return undefined;
	return listBaseline().get(path);
}

function readBlob(blob, options) {
	if (!contents.has(blob)) {
		contents.set(blob, execFileSync('git', ['--no-replace-objects', 'cat-file', 'blob', blob], { cwd: root, env, maxBuffer }));
	}
	const encoding = typeof options === 'string' ? options : options?.encoding;
	// Hand out a copy: callers may modify the buffer they receive.
	const bytes = Buffer.from(contents.get(blob));
	return encoding && encoding !== 'buffer' ? bytes.toString(encoding) : bytes;
}

fs.readFileSync = function readFileSync(target, options) {
	const blob = findBlob(target);
	return blob ? readBlob(blob, options) : originalReadFileSync.apply(this, arguments);
};

fs.existsSync = function existsSync(target) {
	return findBlob(target) ? true : originalExistsSync.apply(this, arguments);
};

fs.promises.readFile = async function readFile(target, options) {
	const blob = findBlob(target);
	return blob ? readBlob(blob, options) : originalReadFile.apply(this, arguments);
};

syncBuiltinESMExports();
