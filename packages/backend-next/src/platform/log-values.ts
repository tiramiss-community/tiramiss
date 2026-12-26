/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { DiagnosticError } from '../application/diagnostic-error.js';

type Value = null | boolean | number | string | Value[] | { [key: string]: Value };
const truncated = '[Truncated]';
const unsupported = '[Unsupported]';
const maxBytes = 64 * 1024;
const maxStringBytes = 8 * 1024;
const positiveBigIntLimit = 10n ** BigInt(maxStringBytes);
const negativeBigIntLimit = -(positiveBigIntLimit / 10n);

function normalizeString(value: string): string {
	if (value.length <= maxStringBytes && Buffer.byteLength(value) <= maxStringBytes) {
		return value;
	}
	const suffix = `…${truncated}`;
	let bytes = Buffer.byteLength(suffix);
	let length = 0;
	for (const character of value) {
		bytes += Buffer.byteLength(character);
		if (bytes > maxStringBytes) {
			break;
		}
		length += character.length;
	}
	return value.slice(0, length) + suffix;
}

function readProperty(value: object, key: string): unknown {
	try {
		return (value as Record<string, unknown>)[key];
	} catch {
		return `${unsupported}: property access failed`;
	}
}

/** Retain only the first 100 keys in the UTF-16 order used by Array.sort(). */
function selectLogKeys(value: object): { keys: string[]; omitted: boolean } {
	const keys: string[] = [];
	let omitted = false;
	// Preserving global lexical selection requires scanning every enumerable key.
	for (const key in value) {
		if (!Object.hasOwn(value, key)) {
			continue;
		}
		if (keys.length === 100) {
			omitted = true;
			if (key >= keys[99]) {
				continue;
			}
			keys.pop();
		}
		let low = 0;
		let high = keys.length;
		while (low < high) {
			const middle = (low + high) >>> 1;
			if (keys[middle] < key) {
				low = middle + 1;
			} else {
				high = middle;
			}
		}
		keys.splice(low, 0, key);
	}
	return { keys, omitted };
}

/** Normalize ordinary diagnostic fields using the upstream standard limits. */
export function normalizeLogFields(fields: Record<string, unknown>, redact?: (key: string) => boolean): Record<string, Value> {
	const seen = new WeakSet<object>();
	// Bound intermediate traversal too, before the final serialized-byte check.
	let remaining = 10_000;
	let remainingBytes = maxBytes;

	function atom(value: null | boolean | number | string): Value {
		const bytes = Buffer.byteLength(JSON.stringify(value));
		if (bytes > remainingBytes) {
			remainingBytes = 0; return truncated;
		}
		remainingBytes -= bytes;
		return value;
	}

	function normalize(value: unknown, depth: number, diagnosticDepth = 0, diagnosticRecord = false): Value {
		if (--remaining < 0 || remainingBytes < 32) {
			return truncated;
		}
		if (value === null) {
			return atom(null);
		}
		if (typeof value === 'string') {
			return atom(normalizeString(value));
		}
		if (typeof value === 'boolean') {
			return atom(value);
		}
		if (typeof value === 'number') {
			return atom(Number.isFinite(value) ? value : String(value));
		}
		if (typeof value === 'bigint') {
			if (value >= positiveBigIntLimit || value <= negativeBigIntLimit) {
				return atom(truncated);
			}
			return atom(normalizeString(value.toString()));
		}
		if (typeof value !== 'object') {
			return atom(`${unsupported}: ${typeof value}`);
		}
		let tracked = false;
		try {
			if (value instanceof Date) {
				return atom(normalizeString(value.toISOString()));
			}
			if (seen.has(value)) {
				return '[Circular]';
			}
			if (depth >= 6) {
				return truncated;
			}
			seen.add(value);
			tracked = true;
			if (value instanceof Error) {
				if (value instanceof DiagnosticError && diagnosticDepth >= 6) {
					return truncated;
				}
				// Keep the established diagnostic policy: external message/stack are omitted.
				const error: Record<string, unknown> = { name: readProperty(value, 'name') };
				if (value instanceof DiagnosticError) {
					error.code = readProperty(value, 'code');
					error.details = readProperty(value, 'details');
				} else if ('code' in value) {
					error.code = readProperty(value, 'code');
				}
				return normalize(error, depth, diagnosticDepth, value instanceof DiagnosticError);
			}
			if (Array.isArray(value)) {
				const result: Value[] = [];
				remainingBytes -= 2;
				const length = Math.min(value.length, 100);
				for (let index = 0; index < length && remaining > 0 && remainingBytes >= 32; index++) {
					remainingBytes--;
					result.push(normalize(readProperty(value, String(index)), depth + 1, diagnosticDepth));
				}
				if (result.length < value.length) {
					result.push(truncated);
				}
				return result;
			}
			const prototype = Object.getPrototypeOf(value);
			if (prototype !== Object.prototype && prototype !== null) {
				return `${unsupported}: object`;
			}
			const result: Record<string, Value> = Object.create(null) as Record<string, Value>;
			remainingBytes -= 2;
			const { keys, omitted } = selectLogKeys(value);
			const count = keys.length;
			let index = 0;
			let omittedKey = false;
			for (; index < count && remaining > 0 && remainingBytes >= 32; index++) {
				const key = keys[index];
				// Avoid encoding an arbitrarily large key just to measure it.
				if (key.length > maxStringBytes || Buffer.byteLength(key) > maxStringBytes) {
					omittedKey = true;
					continue;
				}
				const keyBytes = Buffer.byteLength(JSON.stringify(key)) + 2;
				if (keyBytes + 32 > remainingBytes) {
					omittedKey = true;
					continue;
				}
				const sensitive = /pass|token|secret|authorization|config|privateKey/i.test(key) || Boolean(redact?.(key));
				const child = sensitive ? undefined : readProperty(value, key);
				// Omitted optional fields must not spend the output budget.
				if (!sensitive && child === undefined) {
					continue;
				}
				remainingBytes -= keyBytes;
				// Each trusted adapter's details has its own depth budget; the error chain is bounded separately.
				const childDepth = diagnosticRecord && key === 'details' ? 0 : depth + 1;
				const childDiagnosticDepth = diagnosticRecord ? diagnosticDepth + 1 : diagnosticDepth;
				result[key] = sensitive ? atom('[REDACTED]') : normalize(child, childDepth, childDiagnosticDepth);
			}
			if (omitted || omittedKey || index < keys.length) {
				result[truncated] = truncated;
			}
			return result;
		} catch {
			return `${unsupported}: object access failed`;
		} finally {
			if (tracked) {
				seen.delete(value);
			}
		}
	}

	function size(value: Value): number {
		if (Array.isArray(value)) {
			return 2 + value.reduce<number>((bytes, item, index) => bytes + size(item) + (index ? 1 : 0), 0);
		}
		if (value !== null && typeof value === 'object') {
			return 2 + Object.entries(value).reduce((bytes, [key, item], index) => bytes + Buffer.byteLength(JSON.stringify(key)) + 1 + size(item) + (index ? 1 : 0), 0);
		}
		return Buffer.byteLength(JSON.stringify(value));
	}

	function trim(value: Value): Value {
		if (size(value) <= maxBytes) {
			return value;
		}
		if (Array.isArray(value)) {
			const result: Value[] = [];
			let bytes = 2 + size(truncated);
			for (const item of value) {
				const child = trim(item);
				const childBytes = size(child) + 1;
				if (bytes + childBytes > maxBytes) {
					break;
				}
				bytes += childBytes;
				result.push(child);
			}
			result.push(truncated);
			return result;
		}
		if (value !== null && typeof value === 'object') {
			const result: Record<string, Value> = Object.create(null) as Record<string, Value>;
			let bytes = 2 + Buffer.byteLength(JSON.stringify(truncated)) + 1 + size(truncated);
			for (const key of Object.keys(value).sort()) {
				const child = trim(value[key]);
				const childBytes = Buffer.byteLength(JSON.stringify(key)) + 2 + size(child);
				if (bytes + childBytes > maxBytes) {
					continue;
				}
				bytes += childBytes;
				result[key] = child;
			}
			result[truncated] = truncated;
			return result;
		}
		return truncated;
	}

	const normalized = trim(normalize(fields, 0));
	return normalized !== null && typeof normalized === 'object' && !Array.isArray(normalized)
		? normalized : { value: normalized };
}
