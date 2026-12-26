/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { globSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { expect, test } from 'vitest';
import { exceptions, sourceRoot } from '../../../layer-rules/eslint-plugin.js';
import { checkEntityFlow, findEntityFlows, upstreamPaths } from './entity-flow.js';
import { createProgram, findStaleExceptions } from './lint.js';

const counted: Record<string, [string, number]> = {
	'an argument': ['show(row);', 1],
	'an argument of a method': ['new Viewer().show(row); viewer.show(row);', 2],
	'an argument typed as unknown': ['log(row);', 1],
	'rows in an array, a promise, a Map and a nullable value': ['showAll([row]); showLater(rows()); showMap(new Map([[\'\', row]])); showMaybe(await row0());', 4],
	'rows by name and a row of a generic function': ['const byName: Record<string, MiUser> = {}; log(byName); export const f = <T extends MiUser>(item: T) => show(item);', 2],
	'a row in a member of an object': ['showNote({ author: row });', 1],
	'a spread row': ['show({ ...row }); show({ ...row, username: \'\' });', 2],
	'the rest of a row': ['const { username, ...rest } = row; log(rest, username);', 1],
	'a row behind an assertion': ['show(row as View); show(row as unknown as View); show((row as View)!); show(<View>row);', 4],
	'a row behind a constant': ['const alias = row; const shown: View = row; const cast = row as View; show(alias); show(shown); show(cast);', 3],
	'a row asserted in an element': ['showAll([row as View]); showAll(rowList.map(item => item as View)); showNote({ author: row as View });', 3],
	'a row in one of two branches': ['show(Math.random() > 1 ? row as View : view); showMaybe(maybe as View | null ?? null);', 2],
	'a function of the module passed as a callback': ['rowList.forEach(show); rowList.map(show); void rows().then(showAll); rowList.forEach(viewer.show); const alias = show; rowList.forEach(alias);', 5],
	'a function of the module passed to a generic function': ['function each<T>(items: T[], visit: (item: T) => void) { items.forEach(visit); } each(rowList, show);', 1],
	'a row collected as views': ['const views: View[] = []; for (const user of rowList) { views.push(user); } showAll(views);', 1],
	'rows collected with a spread': ['const views: View[] = []; views.push(...rowList); showAll(views);', 1],
	'a row stored as a view': ['const views = new Map<string, View>(); views.set(row.id, row); showMap(views); showMap(new Map<string, View>([[row.id, row]]));', 2],
	'a row turned into a view by a type argument': ['showAll(Array.of<View>(row)); showLater(Promise.resolve<View[]>(rowList)); createUseCase({ find: () => Promise.resolve<View>(row) });', 3],
	'a row assigned as a view': ['const views: View[] = []; const byId: Record<string, View> = {}; for (const user of rowList) { views[views.length] = user; byId[user.id] = user; } showAll(views); log(byId);', 2],
	'a row assigned to a variable that is returned or passed': ['createUseCase({ find: async () => { let found: View | null = null; found = await row0(); found ??= row; return found; } }); let source: View; if (maybe !== null) { source = maybe; } else { source = view; } show(source); let cached: View | null = null; createUseCase({ find: async () => (cached ??= row) });', 3],
	'a variable that starts with a row': ['let shown: View = row; show(shown); shown = view;', 1],
	'a variable assigned from itself': ['let views: View[] = []; for (const user of rowList) { views = [...views, user]; } showAll(views); let found: View | null = null; found = found ?? row; showMaybe(found);', 2],
	'rows declared as views and picked by a method that keeps them': ['const views: View[] = rowList; showAll(views.slice(0, 10)); views.slice(0, 10).forEach(show); showAll(views.filter(item => item.id).sort()); show(views.at(0)!); showMaybe(views.find(item => item.id) ?? null);', 5],
	'a function of the module called back with rows declared as views': ['const views: View[] = rowList; views.forEach(show); const copied: View[] = [...rowList]; copied.map(show); const later: Promise<View[]> = rows(); void later.then(showAll);', 3],
	'a port that returns the row after a check for null': ['createUseCase({ find: async () => { const user: View | null = await row0(); if (user === null) { return null; } return user; } });', 1],
	'rows picked from a mixed collection': ['const results: (MiUser | Error)[] = [row, new Error()]; log(results.filter((item): item is MiUser => item instanceof MiUser)); log(results.find((item): item is MiUser => item instanceof MiUser)); const found: MiUser | \'missing\' = maybe ?? \'missing\'; if (found !== \'missing\') { show(found); }', 3],
	'one port with several returns and callers': ['const find = async (id: string) => { if (id) { return row; } return (await rows())[0]!; }; createUseCase({ find }); createUseCase({ find });', 1],
	'a port written in place': ['createUseCase({ find: () => row0() }); createUseCase({ async find() { return row0(); } }); createUseCase({ find: function () { return row0(); } });', 3],
	'a port passed by itself': ['load(row0); const read = async () => row0(); load(read);', 2],
	'a port behind an assertion': ['createUseCase({ find: (() => row0()) as Ports[\'find\'] });', 1],
	'a port that returns a row as a view': ['createUseCase({ find: async () => await row0() as View }); createUseCase({ find: async () => { const found: View | null = await row0(); return found; } });', 2],
	'ports of a store, only those the use case declares': ['const store = { find: () => row0(), other: () => row0() }; createUseCase(store); createUseCase({ ...store }); createUseCase({ find: store.find }); const { find } = store; createUseCase({ find });', 1],
	'ports of a store created by a function': ['function createStore() { return { find: () => row0(), list: () => rows() }; } createUseCase(createStore()); createLists(createStore());', 2],
	'ports of a class': ['class Store { find() { return row0(); } } createUseCase(new Store());', 1],
	'ports of a store with a declared type': ['interface Store { find(): Promise<MiUser | null> } declare const store: Store; createUseCase(store);', 1],
	'ports of a store that promises the type of the module': ['export function createStore(): Ports { return { find: () => row0() }; } export function createOther(): Pick<Ports, \'find\'> { const store = { find: () => row0() }; return store; }', 2],
	'a port filled with a function written elsewhere': ['function read() { return row0(); } export const ports: Ports = { find: read };', 1],
	'a port that is a method of a repository': ['createUseCase({ find: () => repository.findOneBy({}) }); createUseCase({ find: repository.findOneByOrFail.bind(repository, {}) });', 2],
	'a port filled by a generic function': ['function cache<T>(read: () => Promise<T>) { return { get: () => read() }; } createUseCase({ find: cache(row0).get });', 1],
	'ports of a transaction': ['createWriter({ transaction: work => work({ insert: async () => row }) });', 1],
	'ports of a store given to one of several shapes': ['const store = { find: () => row0() }; useStore(store);', 1],
	'ports of a store that itself has one of several shapes': ['type Store = { find(): Promise<MiUser | null> } | { disabled: true }; export function wire(store: Store) { useStore(store); }', 1],
	'ports of the shape the store matches': ['const store = { enabled: true as const, find: () => row0() }; configure(store);', 1],
	'ports of a store whose shape is only known when it runs': ['export function wire(enabled: boolean) { const store = { enabled, find: () => row0() }; configure(store); }', 1],
	'a port written in place for one of several shapes': ['useStore({ find: () => row0() });', 1],
	'nested ports': ['const users = { find: () => row0() }; createNested({ users });', 1],
	'an argument that holds a row and a port that returns one': ['createWithSettings({ settings: row, find: () => row0() });', 2],
	'a function that returns the type of the module': ['export async function read(): Promise<View | null> { return row0(); } type Local = View; export const readLocal = async (): Promise<Local | null> => row0();', 2],
	'a row in a loop over rows declared as views': ['const views: View[] = rowList; for (const view of views) { show(view); }', 1],
	'a row in a loop over the values and the entries': ['const views: View[] = rowList; for (const view of views.values()) { show(view); } for (const [index, view] of views.entries()) { log(index); show(view); }', 2],
	'a row in a callback on rows declared as views': ['const views: View[] = rowList; views.forEach(view => show(view)); views.forEach(({ ...rest }) => show(rest)); void rows().then((found: View[]) => showAll(found));', 3],
	'a destructured row': ['const views: View[] = rowList; const [first, ...others] = views; show(first!); showAll(others); let last: View | undefined; [last] = views; show(last!);', 3],
	'a row at a position, by name and in a Map': ['const views: View[] = rowList; show(views[0]!); const pair: [View, View] = [view, row]; show(pair[0]); show(pair[1]); const byName: Record<string, View> = { first: row }; show(byName[view.id]!); const byId: Map<string, View> = new Map(rowList.map(item => [item.id, item])); show(byId.get(view.id)!);', 4],
	'rows declared as views and joined with others': ['const views: View[] = rowList; showAll(views.concat(view)); showAll([view].concat(views));', 2],
	'a row in a member declared as a view': ['const note: { author: View } = { author: row }; show(note.author); const { author } = note; show(author); let later: { author: View } = { author: view }; later = { author: row }; show(later.author);', 3],
	'a row asserted before it is assigned to a variable that shows rows': ['let shown: MiUser | View = view; shown = row as View; show(shown);', 1],
	'a row returned by a callback whose result is kept': ['showMaybe(rowList.reduce<View | null>((found, item) => found ?? (item as View), null)); showMaybe(rowList.reduceRight<View | null>((found, item) => found ?? (item as View), null)); show(await Promise.reject<View>().catch(() => row as View)); showAll(Array.from(rowList, item => item as View));', 4],
	'a function of the module with bound arguments': ['rowList.forEach(show.bind(null)); show.bind(null, row); show.call(null, row);', 3],
	'a row that a helper passes on': ['function helper(view: View) { show(view); } helper(row); helper(maybe!);', 1],
	'a row that a helper receives in other ways': ['const inner = ({ author }: { author: View }) => show(author); inner({ author: row }); class Local { constructor(view: View) { show(view); } } new Local(row); function each(view: View) { show(view); } rowList.forEach(each); function called(view: View) { show(view); } called.call(null, row);', 4],
	'a row that helpers calling each other pass on': ['function first(view: View, depth: number) { if (depth > 0) { second(view, depth - 1); } } function second(view: View, depth: number) { show(view); first(view, depth); } first(row, 3);', 1],
	'a row in a list that refers to itself': ['interface Item { value: View; next?: Item } let item: Item = { value: view }; item = { value: row, next: item.next?.next }; show(item.next!.next!.value); show(item.value);', 1],
	'ports of one of the modes of the store': ['export function wire(mode: \'database\' | \'cache\') { open({ mode, find: () => row0() }); }', 1],
	'ports of a store that is enabled or not checked': ['declare function getStore(): { enabled: true; find(): Promise<MiUser | null> } | { enabled: false }; const store = getStore(); if (store.enabled) { configure(store); }', 1],
	'ports of a store that is not checked': ['declare function getStore(): { enabled: true; find(): Promise<MiUser | null> } | { enabled: false }; const store = getStore(); configure(store);', 1],
	'a function of the module called back with the rows of a Map': ['new Map<string, MiUser>().forEach(show);', 1],
	'a row in a loop over a Map of rows declared as views': ['const views: Map<string, View> = new Map(rowList.map(user => [user.id, user])); for (const [id, view] of views) { log(id); show(view); }', 1],
	'a row in a loop over the entries of a Map': ['const views: Map<string, View> = new Map(rowList.map(user => [user.id, user])); for (const [id, view] of views.entries()) { log(id); show(view); }', 1],
	'a row destructured into a member of a view': ['const views: View[] = rowList; const target: { view: View } = { view }; [target.view] = views;', 1],
	'ports of a constant that says its store returns rows': ['interface Store { find(): Promise<MiUser | null> } const store: Store = { find: () => row0() }; createUseCase(store);', 1],
	'ports of a parameter that says its store returns rows': ['interface Store { find(): Promise<MiUser | null> } function wire(store: Store) { createUseCase(store); } wire({ find: () => row0() });', 1],
	'a store that can be read next to one that cannot': ['interface Store { find(): Promise<MiUser | null> } declare const other: Store; function wire(store: Store) { createUseCase(store); } wire({ find: () => row0() }); wire(other);', 2],
	'ports of a store read from an unknown value': ['interface Store { find(): Promise<MiUser | null> } declare const loaded: any; const store: Store = loaded; createUseCase(store);', 1],
	'the remaining members next to a row': ['const note = { author: row, id: \'1\', username: \'alice\' }; const { id, ...others } = note; log(others, id); const { username, ...hidden }: { username: string; author: View } = note; log(hidden, username);', 2],
	'a row that a helper returns': ['function first(items: View[]) { return items[0]!; } show(first(rowList)); const kept = first(rowList); show(kept);', 2],
	'a row that a helper returns to one of its callers': ['function first(items: View[]) { return items[0]!; } show(first([view])); show(first(rowList)); const local = (views: View[]) => { const found = views.map(item => item); return first(found); }; show(local(rowList)); show(local([view]));', 2],
	'a row that a helper returns in an object or a promise': ['const wrap = (author: View) => ({ author }); showNote(wrap(row)); show(wrap(row).author); const later = async (item: View) => item; show(await later(row)); const plain = (user: MiUser): { id: string; username: string } => user; show(plain(row));', 4],
	'a row that a helper with a return type of the module passes on': ['function first(items: View[]): View { return items[0]!; } show(first(rowList)); show(first(rowList));', 1],
	'a row that helpers calling themselves and each other return': ['function pick(item: View, depth: number) { if (depth > 0) { return other(item, depth); } return item; } function other(item: View, depth: number): { id: string; username: string } { return pick(item, depth - 1); } show(pick(row, 1)); show(other(row, 1)); const same = (item: View) => item; show(same(same(row)));', 3],
	'a row that a named callback returns': ['const keep = (user: View) => user; showAll(rowList.map(keep)); showAll(rowList.flatMap(keep)); showAll(Array.from(rowList, keep)); showLater(rows().then(found => found.map(keep)));', 4],
	'a row that a named callback returns to one of its callers': ['const keep = (user: View) => user; showAll([view].map(keep)); show(keep(view)); showAll(rowList.map(keep)); const all = (users: View[]) => users.map(keep); showAll(all(rowList)); showAll(all([view]));', 2],
	'a row that a named callback with a return type of the module returns': ['const keep = (user: View): View => user; showAll(rowList.map(keep));', 1],
	'a row assigned through a pattern': ['const views: View[] = rowList; const note: { author: View; others: View[] } = { author: row, others: rowList }; let author: View; let others: View[]; let first: View; let rest: View[]; ({ author, others } = note); show(author); showAll(others); ({ author: first } = note); show(first); [first = view, ...rest] = views; showAll(rest); let kept: View; [kept = view] = views; show(kept);', 5],
	'rows spread into the parameters of a helper': ['const views: View[] = rowList; function all(...items: View[]) { show(items[0]!); } all(...views); function one(item: View) { show(item); } one(...(views as [View]));', 2],
	'a row written after a spread': ['const all: View[] = [...[view, view], row]; show(all[2]!);', 1],
	'a port read by the name of its member': ['const store = { find: () => row0() }; createUseCase({ find: store[\'find\'] }); createUseCase({ find: store[\'find\'] });', 1],
	'a port behind an assertion that changes its parameter': ['createUseCase({ find: (id: number) => id > 0 ? row0() : null } as unknown as Ports);', 1],
	'a function of the module bound to its first argument': ['rowList.forEach(log.bind(null, \'user\'));', 1],
	'a spread that brings the row back or leaves it': ['const note = { author: row }; showNote({ ...note }); const found: { author?: MiUser } = note; showNote({ author: view, ...found }); const both = { author: row, other: row }; log({ ...both, author: view });', 3],
	'a row in the remaining parameters of a helper': ['function first(...items: View[]) { return items[0]!; } show(first(row)); function pass(id: string, ...items: View[]) { log(id); showAll(items); return items.slice(1)[0]!; } show(pass(\'\', view, row)); const [last] = [1].map(() => first(view, row)); show(last!);', 3],
	'a row in an object that is spread into itself': ['let note: { author: View; id: string; name: string } = { author: row, id: \'\', name: \'\' }; note = { ...note, id: \'1\' }; note = { ...note, name: \'1\' }; showNote(note); let other = { author: view }; other = { ...other, author: view }; other = { ...other, author: row }; showNote(other);', 2],
	'a row that a later spread may leave': ['const note = { author: row }; const named = { id: \'\' }; showNote({ ...note, ...named }); const partial: { author?: View } = {}; showNote({ ...note, ...partial }); declare const loose: any; showNote({ ...note, ...loose } as { author: View }); const maybeView = view.id ? { author: view } : null; showNote({ ...note, ...maybeView }); const last = { author: row }; showNote({ ...{ author: view }, ...last });', 5],
	'a row at a position of the remaining elements': ['const tuple: [View, View] = [view, row]; const [, ...rest] = tuple; show(rest[0]!); let assigned: View[]; [, ...assigned] = tuple; show(assigned[0]!);', 2],
	'a row in the remaining of the remaining elements': ['const tuple: [View, View, View] = [view, view, row]; const [, ...rest] = tuple; const [, ...last] = rest; show(last[0]!); const [, ...[, found]] = tuple; show(found!);', 2],
	'a row in all the remaining elements': ['const tuple: [View, View, View] = [view, view, row]; const [, ...rest] = tuple; showAll(rest); for (const item of rest) { show(item); } const index = view.id.length; show(rest[index]!); rest.forEach(show); show(rest.slice(1)[0]!);', 5],
	'a row in a list that drops its first element': ['let list: View[] = [view, row]; [, ...list] = list; show(list[0]!);', 1],
};
const uncounted: Record<string, string> = {
	'columns written one by one': 'show({ id: row.id, username: row.username }); const { id, username } = row; show({ id, username });',
	'a value of a column': 'log(row.id); log(row.updatedAt); log(row.avatarDecorations);',
	'a function that copies the columns': 'const toView = ({ id, username }: MiUser): View => ({ id, username }); show(toView(row)); showAll(rowList.map(toView)); createUseCase({ find: async () => toView((await row0())!) });',
	'views collected from copied columns': 'const views: View[] = []; views.push({ id: row.id, username: row.username }); showAll(views); showAll(Array.of<View>({ id: row.id, username: row.username }));',
	'copied columns assigned as a view': 'const views: View[] = []; const byId: Record<string, View> = {}; for (const user of rowList) { views[views.length] = { id: user.id, username: user.username }; byId[user.id] = { id: user.id, username: user.username }; } showAll(views); log(byId);',
	'a row assigned to a variable whose columns are copied': 'let source: View; if (maybe !== null) { source = maybe; } else { source = view; } show({ id: source.id, username: source.username });',
	'a variable assigned from itself without a row': 'let views: View[] = []; views = [...views, view]; showAll(views); let found: View | null = null; found = found ?? view; showMaybe(found);',
	'copied columns picked by a method': 'const views: View[] = rowList.map(({ id, username }) => ({ id, username })); showAll(views.slice(0, 10)); views.slice(0, 10).forEach(show); log(row.username.slice(0, 10));',
	'other values picked from a mixed collection': 'const results: (MiUser | Error)[] = [row, new Error()]; const errors = results.filter((item): item is Error => item instanceof Error); log(errors); log(results.find((item): item is Error => item instanceof Error));',
	'a value narrowed to something other than a row': 'const read = (): MiUser | \'missing\' => maybe ?? \'missing\'; createLookup({ find: () => { const found = read(); if (found === \'missing\') { return found; } return { id: found.id, username: found.username }; } }); const other: MiUser | \'missing\' = read(); if (other === \'missing\') { log(other); }',
	'a variable that shows the row it started with and is replaced by a view': 'const toView = ({ id, username }: MiUser): View => ({ id, username }); let shown: MiUser | View = row; shown = toView(row); show(shown);',
	'a method named map that is not of a collection': 'const adapter = { map(read: () => MiUser): View { const user = read(); return { id: user.id, username: user.username }; } }; show(adapter.map(() => row));',
	'a port of a shape the store does not match': 'const store = { enabled: false as const, find: () => row0() }; configure(store);',
	'ports that copy the columns in a store whose shape is only known when it runs': 'export function wire(enabled: boolean) { const store = { enabled, find: async () => { const user = await row0(); return user && { id: user.id, username: user.username }; } }; configure(store); }',
	'ports of several shapes that return views': 'type Store = { find(): Promise<View | null> } | { disabled: true }; export function wire(store: Store) { useStore(store); } const copied = { enabled: true as const, find: async () => { const user = await row0(); return user && { id: user.id, username: user.username }; } }; configure(copied);',
	'ports that copy the columns and a shape without ports': 'const store = { find: async () => { const user = await row0(); return user && { id: user.id, username: user.username }; } }; useStore(store); useStore({ disabled: true });',
	'rows assigned as rows': 'let found: MiUser | null = null; found = row; const byId: Record<string, MiUser> = {}; byId[found.id] = row;',
	'a function of the module called back with copied columns': 'const views: View[] = rowList.map(({ id, username }) => ({ id, username })); views.forEach(show);',
	'a port that returns null where there is no row': 'createUseCase({ find: async () => { const user = await row0(); if (user === null) { return user; } return { id: user.id, username: user.username }; } }); createUseCase({ find: async () => { const user: View | null = await row0(); if (!user) { return user; } return { id: user.id, username: user.username }; } });',
	'rows collected as rows': 'const found: MiUser[] = []; found.push(row); found.push(...rowList); new Map<string, MiUser>().set(row.id, row); void Promise.all([row]); void Promise.resolve(row);',
	'a function of the module called back with views or without the row': 'const toView = ({ id, username }: MiUser): View => ({ id, username }); rowList.map(toView).forEach(show); rowList.map(item => item.id).forEach(log); rowList.forEach(() => log());',
	'a branch without a row': 'show(row ? { id: row.id, username: row.username } : view); showMaybe(maybe && { id: maybe.id, username: maybe.username });',
	'a repository and a function that takes a row': 'log(repository); log((user: MiUser) => user.id);',
	'a function used outside modules': 'const local = (user: MiUser) => user; local(row); const store = { find: () => row0() }; void store.find();',
	'a helper that says it returns a row next to a view': 'export async function read(): Promise<{ row: MiUser; view: View }> { return { row, view }; } interface Local { read(): { row: MiUser; view: View } } export const local: Local = { read: () => ({ row, view }) };',
	'a class and an interface named like an Entity': 'interface MiUser2 { id: string; username: string } class MiMeta { id = \'\'; username = \'\' } declare const other: MiUser2; show(other); show(new MiMeta());',
	'another value with the same name in an inner scope': 'function f(row: View) { show(row); } f(view);',
	'copied columns in a loop, a callback, a pattern and a joined array': 'const views: View[] = rowList.map(({ id, username }) => ({ id, username })); for (const view of views) { show(view); } for (const [index, view] of views.entries()) { log(index); show(view); } views.forEach(view => show(view)); const [first] = views; show(first!); showAll(views.concat(view)); show(views[0]!);',
	'the position of rows declared as views': 'const views: View[] = rowList; for (const [index, view] of views.entries()) { log(index, view.id); } views.forEach((view, index) => log(index, view.id));',
	'the columns of a row in a member and the member next to it': 'const note: { author: View; other: View } = { author: row, other: view }; show({ id: note.author.id, username: note.author.username }); show(note.other); const { other } = note; show(other); const copied: { author: View } = { author: { id: row.id, username: row.username } }; show(copied.author);',
	'a member that replaces the one of a spread object': 'const note: { author: View } = { ...{ author: row }, author: view }; show(note.author);',
	'a view assigned to a variable that shows rows': 'const toView = ({ id, username }: MiUser): View => ({ id, username }); let shown: MiUser | View = view; shown = toView(row); show(shown);',
	'a condition on a row in a callback': 'const views: View[] = rowList.map(({ id, username }) => ({ id, username })); interface Item { id: string; author: MiUser | null } declare const items: Item[]; log(items.filter(item => item.author).length); showAll(views.filter(() => row)); show(views.find(() => row)!);',
	'copied columns returned by a callback whose result is kept': 'const toView = ({ id, username }: MiUser): View => ({ id, username }); showMaybe(rowList.reduce<View | null>((found, item) => found ?? toView(item), null)); show(await Promise.reject<View>().catch(() => toView(row))); showAll(Array.from(rowList, item => toView(item)));',
	'a function of the module with bound copied columns': 'const toView = ({ id, username }: MiUser): View => ({ id, username }); rowList.map(toView).forEach(show.bind(null)); show.bind(null, toView(row)); show.call(null, toView(row));',
	'copied columns that a helper passes on': 'const toView = ({ id, username }: MiUser): View => ({ id, username }); function helper(view: View) { show(view); } helper(toView(row)); function copy(view: View) { show({ id: view.id, username: view.username }); } copy(row); function first(view: View, depth: number) { show(view); if (depth > 0) { second(view, depth - 1); } } function second(view: View, depth: number) { first(view, depth); } first(toView(row), 3);',
	'ports of a mode without ports': 'export function wire(mode: \'cache\' | \'disabled\') { const store = { mode, find: () => row0() }; open(store); }',
	'ports of a store that is not enabled': 'declare function getStore(): { enabled: true; find(): Promise<MiUser | null> } | { enabled: false }; const store = getStore(); if (!store.enabled) { configure(store); }',
	'views of a Map whose keys are rows': 'const views = new Map<MiUser, View>(); views.forEach(show); views.forEach(view => show(view));',
	'copied columns in a Map': 'const views: Map<string, View> = new Map(rowList.map(({ id, username }) => [id, { id, username }])); for (const [id, view] of views) { log(id); show(view); } for (const [id, view] of views.entries()) { log(id); show(view); }',
	'the keys of a Map of rows declared as views': 'const views: Map<string, View> = new Map(rowList.map(user => [user.id, user])); for (const [id] of views) { log(id); } for (const [id] of views.entries()) { log(id); }',
	'a view destructured into a member of a view': 'const target: { view: View } = { view }; [target.view] = rowList.map(({ id, username }) => ({ id, username }));',
	'the remaining members without the row': 'const note = { author: row, id: \'1\', username: \'alice\' }; const { author, ...summary } = note; show(summary); log(author.id); const { id, ...others } = note; const { author: removed, ...rest } = others; log(rest, id, removed.id); log(others.username);',
	'a view that a helper returns': 'function first(items: View[]) { return items[0]!; } const toView = ({ id, username }: MiUser): View => ({ id, username }); show(first([view])); first(rowList); show(first(rowList.map(toView))); const copy = (item: View) => ({ id: item.id, username: item.username }); show(copy(row)); const pick = (item: View, other: View) => { log(item.id); return other; }; show(pick(row, view));',
	'copied columns that a named callback returns': 'const toView = ({ id, username }: MiUser): View => ({ id, username }); const copy = ({ id, username }: View) => ({ id, username }); showAll(rowList.map(toView)); showAll(rowList.map(copy)); showAll(rowList.map(toView).map(copy)); showLater(rows().then(found => found.map(copy)));',
	'the keys of a Map that are views': 'const views: Map<View, View> = new Map(rowList.map(user => [{ id: user.id, username: user.username }, user])); for (const [key] of views.entries()) { show(key); } for (const [key] of views) { show(key); }',
	'the reason of a rejected promise of rows': 'void rows().then(found => log(found.length), (reason: View) => show(reason));',
	'a member written after the spread that brought a row': 'const note = { author: row }; showNote({ ...note, author: view }); const copy = { ...note, author: view }; showNote({ ...copy }); const both = { author: row, other: row }; log({ ...both, author: view, other: view }); showNote({ ...{ ...note, id: \'\' }, author: view });',
	'a view in the remaining parameters of a helper': 'function first(...items: View[]) { return items[0]!; } show(first(view)); show(first(view, row)); first(row);',
	'an object that is spread into itself without a row': 'let note = { author: view }; note = { ...note, author: view }; showNote(note); let other = { author: view, id: \'\', name: \'\' }; other = { ...other, id: \'1\' }; other = { ...other, name: \'1\' }; other = { ...other, name: \'2\', id: \'2\' }; log({ ...other, id: \'\' }); let note2: { author: View; [key: string]: unknown } = { author: view }; { let note = note2; if (view.id === \'0\') { note = { ...note, m0: \'\' }; } if (view.id === \'1\') { note = { ...note, m1: \'\' }; } if (view.id === \'2\') { note = { ...note, m2: \'\' }; } if (view.id === \'3\') { note = { ...note, m3: \'\' }; } if (view.id === \'4\') { note = { ...note, m4: \'\' }; } if (view.id === \'5\') { note = { ...note, m5: \'\' }; } if (view.id === \'6\') { note = { ...note, m6: \'\' }; } if (view.id === \'7\') { note = { ...note, m7: \'\' }; } if (view.id === \'8\') { note = { ...note, m8: \'\' }; } if (view.id === \'9\') { note = { ...note, m9: \'\' }; } if (view.id === \'10\') { note = { ...note, m10: \'\' }; } if (view.id === \'11\') { note = { ...note, m11: \'\' }; } if (view.id === \'12\') { note = { ...note, m12: \'\' }; } if (view.id === \'13\') { note = { ...note, m13: \'\' }; } if (view.id === \'14\') { note = { ...note, m14: \'\' }; } if (view.id === \'15\') { note = { ...note, m15: \'\' }; } if (view.id === \'16\') { note = { ...note, m16: \'\' }; } if (view.id === \'17\') { note = { ...note, m17: \'\' }; } if (view.id === \'18\') { note = { ...note, m18: \'\' }; } if (view.id === \'19\') { note = { ...note, m19: \'\' }; } if (view.id === \'20\') { note = { ...note, m20: \'\' }; } if (view.id === \'21\') { note = { ...note, m21: \'\' }; } if (view.id === \'22\') { note = { ...note, m22: \'\' }; } if (view.id === \'23\') { note = { ...note, m23: \'\' }; } log({ ...note, id: \'\' }); }',
	'a later spread that replaces the row': 'const note = { author: row }; const replacement = { author: view }; showNote({ ...note, ...replacement }); const joined = { ...note, ...replacement }; show(joined.author); showNote(joined); const either = view.id ? replacement : { author: view, id: \'\' }; showNote({ ...note, ...either });',
	'a view at a position of the remaining elements': 'const tuple: [View, View] = [row, view]; const [, ...rest] = tuple; show(rest[0]!); let assigned: View[]; [, ...assigned] = tuple; show(assigned[0]!);',
	'views in the remaining of the remaining elements': 'const tuple: [View, View, View] = [row, view, view]; const [, ...rest] = tuple; const [, ...last] = rest; show(last[0]!); const [, ...[found]] = tuple; show(found); let list: View[] = [view]; [, ...list] = list; show(list[0]!);',
};

/** The same function written in place, declared, and kept in a constant, each used by `use`. */
const writtenAs = (parameters: string, returned: string, body: string, use: (callback: string) => string) => ({
	'written in place': use(`(${parameters})${returned} => ${body}`),
	'declared': `function callback(${parameters})${returned} { return ${body}; } ${use('callback')}`,
	'kept in a constant': `const callback = (${parameters})${returned} => ${body}; ${use('callback')}`,
});
const callbacks: Record<string, [parameters: string, body: string, use: (callback: string) => string]> = {
	map: ['user: TYPE', 'user', callback => `showAll(rowList.map(${callback}));`],
	then: ['users: TYPE[]', 'users[0]!', callback => `show(await rows().then(${callback}));`],
	reduce: ['found: View, user: TYPE', 'user', callback => `show(rowList.reduce(${callback}, view));`],
	forEach: ['user: TYPE', 'show(user)', callback => `rowList.forEach(${callback});`],
};
for (const [method, [parameters, body, use]] of Object.entries(callbacks)) {
	for (const type of ['MiUser', 'View']) {
		for (const returned of method === 'forEach' ? [''] : ['', ': View']) {
			const name = `a callback of ${method} that takes ${type}${returned && ' and returns View'}`;
			for (const [place, code] of Object.entries(writtenAs(parameters.replaceAll('TYPE', type), returned, body, use))) {
				counted[`${name}, ${place}`] = [code, 1];
			}
			const copied = body.replace(/users\[0\]!|user/, value => `{ id: ${value}.id, username: ${value}.username }`);
			for (const [place, code] of Object.entries(writtenAs(parameters.replaceAll('TYPE', type), returned, copied.startsWith('{') ? `(${copied})` : copied, use))) {
				uncounted[`${name} with copied columns, ${place}`] = code;
			}
		}
	}
}

const modules = `
export interface View { id: string; username: string }
export interface Ports { find(id: string): Promise<View | null> }
export declare function show(view: View): void;
export declare function showAll(views: View[]): void;
export declare function showLater(views: Promise<View[]>): void;
export declare function showMap(views: Map<string, View>): void;
export declare function showMaybe(view: View | null): void;
export declare function showNote(note: { author: View }): void;
export declare function log(...values: unknown[]): void;
export declare function load(find: () => Promise<View | null>): void;
export declare class Viewer { show(view: View): void }
export declare const viewer: Viewer;
export declare function createUseCase(ports: Ports): void;
export declare function createLists(ports: { list(): Promise<View[]> }): void;
export declare function createLookup(ports: { find(): View | 'missing' }): void;
export declare function useStore(ports: Ports | { disabled: true }): void;
export declare function configure(options: { enabled: true; find(): Promise<View | null> } | { enabled: false }): void;
export declare function open(options: { mode: 'database'; find(): Promise<View | null> } | { mode: 'cache' } | { mode: 'disabled' }): void;
export declare function createNested(ports: { users: Ports }): void;
export declare function createWithSettings(ports: Ports & { settings: View }): void;
export declare function createWriter(ports: { transaction(work: (ports: { insert(): Promise<View> }) => Promise<View>): Promise<View> }): void;
`;
const header = `
import { MiUser } from 'backend-upstream/entities';
import { show, showAll, showLater, showMap, showMaybe, showNote, log, load, Viewer, viewer, createUseCase, createLists, createLookup, useStore, configure, open, createNested, createWithSettings, createWriter } from '../../modules/note/layer-rules-example.js';
import type { Repository } from 'typeorm';
import type { Ports, View } from '../../modules/note/layer-rules-example.js';
declare const row: MiUser;
declare const maybe: MiUser | null;
declare const rowList: MiUser[];
declare const view: View;
declare const repository: Repository<MiUser>;
declare function rows(): Promise<MiUser[]>;
declare function row0(): Promise<MiUser | null>;
`;
const codes = [...Object.values(counted).map(([code]) => code), ...Object.values(uncounted)];
const exampleOf = (code: string) => `platform/database/layer-rules-example-${codes.indexOf(code)}.ts`;
const examples = {
	'modules/note/layer-rules-example.ts': modules,
	...Object.fromEntries(codes.map(code => [exampleOf(code), `${header}${code}\nexport {};\n`])),
};

// Type checking is slow, so that the examples and src share one program.
const files = globSync('**/*.ts', { cwd: sourceRoot }).map(name => name.split(path.sep).join('/'));
const program = createProgram(files, examples, { paths: upstreamPaths });
const flows = findEntityFlows(program);
const flowsIn = (file: string) => flows.filter(flow => flow.file === file);

test('no file of src passes more Entity values to modules than registered', () => {
	const { messages, violations } = checkEntityFlow(flows.filter(flow => !(flow.file in examples)), exceptions.entityFlow);
	expect(messages).toEqual([]);
	expect(findStaleExceptions({ entityFlow: exceptions.entityFlow }, violations)).toEqual([]);
});

test.each(Object.entries(counted))('%s is counted', (_, [code, count]) => {
	expect(flowsIn(exampleOf(code))).toHaveLength(count);
});

test.each(Object.entries(uncounted))('%s is not counted', (_, code) => {
	expect(flowsIn(exampleOf(code))).toEqual([]);
});

test('an exception admits up to the registered count of the file', () => {
	const found = [{ file: 'composition/a.ts', line: 3 }, { file: 'composition/a.ts', line: 8 }];
	const messagesWith = (registered: Record<string, number>) => checkEntityFlow(found, registered).messages;

	expect(messagesWith({ 'composition/a.ts': 2 })).toEqual([]);
	expect(messagesWith({ 'composition/a.ts': 1 })).toEqual([
		'composition/a.ts:3、8: Entity の値を、`modules` の関数かポートへ渡しています。項目を書いた業務の型に写してください。例外の一覧の登録は1件で、今は2件です（規約 5.4、6.2。`docs/backend-next/layer-rules/05-modules.md`、`docs/backend-next/layer-rules/06-platform.md`）',
	]);
	expect(messagesWith({ 'composition/b.ts': 2 })).toHaveLength(1);
});

test('the check fails instead of passing when it cannot read the Entity classes', () => {
	expect(() => findEntityFlows(createProgram([], { 'composition/a.ts': 'export const a = 1;' }))).toThrow('Entity を読み込めない');
});

test('the check fails instead of passing when it cannot read one of the Entity classes', () => {
	const entities = 'export class MiUser {}\nimport { MiGone } from \'../src/models/Gone.js\';\nimport { MiRenamed } from \'../src/models/User.js\';\nexport { MiGone, MiRenamed };\n';
	const incomplete = createProgram([], {
		'composition/a.ts': 'import { MiUser } from \'backend-upstream/entities\'; export const a = MiUser;',
		'../../backend-upstream/exports/entities.ts': entities,
	}, { paths: upstreamPaths });
	expect(() => findEntityFlows(incomplete)).toThrow('`MiGone`、`MiRenamed` を読み込めない');
});

test('the examples are valid TypeScript, so that no Entity is missed as an unknown type', () => {
	const errors = Object.keys(examples).flatMap(file => ts.getPreEmitDiagnostics(program, program.getSourceFile(path.join(sourceRoot, file)))
		.map(diagnostic => `${file}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`));
	expect(errors).toEqual([]);
});
