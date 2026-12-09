/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
export function createClipUpdates(publish: (id: string, type: 'updated' | 'deleted') => void) {
	const pending = new Map<string, { timer: ReturnType<typeof setTimeout>; trailing: boolean }>();

	function schedule(id: string) {
		return setTimeout(() => {
			const entry = pending.get(id);
			pending.delete(id);
			if (entry?.trailing) {
				publish(id, 'updated');
			}
		}, 3000);
	}

	return {
		updated(id: string) {
			const entry = pending.get(id);
			if (entry) {
				clearTimeout(entry.timer);
				entry.trailing = true;
				entry.timer = schedule(id);
			} else {
				publish(id, 'updated');
				pending.set(id, { timer: schedule(id), trailing: false });
			}
		},
		deleted(id: string) {
			const entry = pending.get(id);
			if (entry) {
				clearTimeout(entry.timer);
				pending.delete(id);
			}
			publish(id, 'deleted');
		},
		close() {
			for (const entry of pending.values()) {
				clearTimeout(entry.timer);
			}
			pending.clear();
		},
	};
}
