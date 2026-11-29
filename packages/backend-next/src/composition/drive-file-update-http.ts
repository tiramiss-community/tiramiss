/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { createDriveFileMutations } from '../modules/drive/file-update.js';
import { DriveFileError } from '../modules/drive/files.js';
import { createApiEndpoints } from '../http/api-endpoint.js';
import { createTokenAuthenticator } from '../platform/database/authenticate.js';
import { createDriveFileMutationStore } from '../platform/database/drive-file-update.js';
import { appendModerationLog } from '../platform/database/moderation-log.js';
import { createIdCodec } from '../platform/id-codec.js';
import type { RuntimeResources } from './create-runtime.js';
import type { RuntimeConfig } from '../config/types.js';
export function createDriveFileMutationsHttp(resources: Pick<RuntimeResources, 'dataSource' | 'postingStream' | 'logger'>, config: RuntimeConfig) {
	const ids = createIdCodec(config.id);
	const pending = new Set<Promise<void>>();

	function start(work: () => Promise<unknown>, effect: string) {
		const task = Promise.resolve().then(work).then(() => {}, error => {
			resources.logger.error('drive-file.effect-failed', { effect, error });
		});
		pending.add(task);
		void task.then(() => pending.delete(task));
	}

	const application = createDriveFileMutations({
		...createDriveFileMutationStore(resources.dataSource.manager, { url: config.url, ...config.noteMedia, createdAtFromId: ids.createdAtFromId }),
		publish: (userId, body) => start(() => resources.postingStream.drive(userId, 'fileUpdated', body), 'publish'),
		audit: entry => start(() => appendModerationLog(resources.dataSource.manager, entry, ids.newId), 'audit'),
	});
	return {
		app: createApiEndpoints({ authenticate: createTokenAuthenticator(resources.dataSource.manager, resources.logger), logger: resources.logger,
																												endpoints: ([['update', 'update'], ['moveBulk', 'move-bulk']] as const).map(([operation, name]) => ({
																													name: `drive/files/${name}`, access: { requireCredential: true, kind: 'write:drive' },
																													handle: (access, input) => application[operation](access, input, Date.now()),
																													errors: error => error instanceof DriveFileError ? { message: error.message, code: error.code, id: error.id } : undefined,
																												})),
		}),
		async idle() {
			while (pending.size > 0) {
				await Promise.all([...pending]);
			}
		},
	};
}
