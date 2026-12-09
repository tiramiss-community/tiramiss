/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { expect, test } from 'vitest';
import { Hono } from 'hono';
import { drainHttpAppWork, registerHttpAppWork } from '../../../src/composition/http-app-work.js';
test('drain starts each registered feature concurrently and waits for all successful work', async () => {
	const app = new Hono();
	let release!: () => void;
	let firstStarted = false;
	let secondStarted = false;
	let drained = false;
	registerHttpAppWork(app, async () => {
		firstStarted = true;
		await new Promise<void>(resolve => {
			release = resolve;
		});
	});
	registerHttpAppWork(app, async () => {
		secondStarted = true;
	});
	const drain = drainHttpAppWork(app).then(() => {
		drained = true;
	});
	await new Promise(resolve => setImmediate(resolve));
	expect(firstStarted).toBe(true);
	expect(secondStarted).toBe(true);
	expect(drained).toBe(false);
	release();
	await drain;
	expect(drained).toBe(true);
});
test('a rejected feature waits for every other callback to finish before returning the failure', async () => {
	const app = new Hono();
	const failure = Error('drain failed');
	let release!: () => void;
	let otherFinished = false;
	let settled = false;
	registerHttpAppWork(app, async () => {
		throw failure;
	});
	registerHttpAppWork(app, async () => {
		await new Promise<void>(resolve => {
			release = resolve;
		});
		otherFinished = true;
	});
	const drain = drainHttpAppWork(app).then(() => undefined, error => {
		settled = true;
		return error;
	});
	await new Promise(resolve => setImmediate(resolve));
	expect(settled).toBe(false);
	expect(otherFinished).toBe(false);
	release();
	expect(await drain).toBe(failure);
	expect(otherFinished).toBe(true);
	await drainHttpAppWork(new Hono());
});
