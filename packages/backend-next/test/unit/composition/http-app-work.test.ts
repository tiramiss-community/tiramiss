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
		firstStarted = true; await new Promise<void>(resolve => {
			release = resolve; 
		}); 
	});
	registerHttpAppWork(app, async () => {
		secondStarted = true; 
	});
	const drain = drainHttpAppWork(app).then(() => {
		drained = true; 
	});
	await Promise.resolve();
	expect(firstStarted).toBe(true);
	expect(secondStarted).toBe(true);
	expect(drained).toBe(false);
	release();
	await drain;
	expect(drained).toBe(true);
});
test('a rejected feature preserves the drain failure while other registered work starts', async () => {
	const app = new Hono();
	let otherStarted = false;
	registerHttpAppWork(app, async () => {
		throw Error('drain failed'); 
	});
	registerHttpAppWork(app, async () => {
		otherStarted = true; 
	});
	await expect(drainHttpAppWork(app)).rejects.toThrow('drain failed');
	expect(otherStarted).toBe(true);
	await drainHttpAppWork(new Hono());
});
