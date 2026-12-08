/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { loadConfig } from '../config/load-config.js';
import { createLogger } from '../platform/logger.js';
import { logBootDiagnostics } from '../platform/boot-diagnostics.js';
import { flushLogOutput } from '../platform/log-output.js';
import { installProcessErrorHandlers } from '../platform/process-errors.js';
import type { RuntimeConfig } from '../config/types.js';
import type { RunningProcess } from '../processes/lifecycle.js';
import type { ProcessRole } from '../processes/protocol.js';

export async function runChild(
	role: ProcessRole,
	start: (config: RuntimeConfig) => Promise<RunningProcess>,
): Promise<void> {
	const logger = createLogger(role);
	const removeProcessErrorHandlers = installProcessErrorHandlers(logger);
	let running: RunningProcess | undefined;
	let stopping = false;
	let failed = false;
	let finishing = false;
	let shutdownMs = 30000;
	let forced: NodeJS.Timeout | undefined;

	let done!: () => void;
	const completed = new Promise<void>((resolve) => {
		done = resolve;
	});
	let startup = setTimeout(() => {
		logger.error('startup.timeout');
		process.exit(1);
	}, 30000);

	const finish = async () => {
		if (finishing) {
			return;
		}
		finishing = true;

		try {
			await running?.stop();
		} catch (error) {
			failed = true;
			logger.error('shutdown.failed', { error });
		}

		// Keep the existing forced deadline active while the output is draining.
		if (!await flushLogOutput(shutdownMs)) {
			process.exit(1);
		}

		clearTimeout(forced);
		clearTimeout(startup);
		process.off('SIGTERM', onSignal);
		process.off('SIGINT', onSignal);
		process.off('disconnect', onDisconnect);
		removeProcessErrorHandlers();
		if (process.connected) {
			process.disconnect?.();
		}
		process.exitCode = failed ? 1 : 0;
		done();
	};

	const stop = (failure: boolean) => {
		failed ||= failure;
		// シグナルを受けるたびに停止期限を延ばすと、停止できないプロセスが残り続ける。
		if (stopping) {
			return;
		}

		stopping = true;
		clearTimeout(startup);
		forced = setTimeout(() => {
			logger.error('shutdown.timeout');
			process.exit(1);
		}, shutdownMs);
		if (running) {
			void finish();
		}
	};

	const onSignal = () => {
		stop(false);
	};
	const onDisconnect = () => {
		// 親を失った子が単独でリクエストやジョブを受け続けないよう、IPC 切断も停止理由にする。
		stop(true);
	};

	process.on('SIGTERM', onSignal);
	process.on('SIGINT', onSignal);
	process.on('disconnect', onDisconnect);

	try {
		const config = await loadConfig();
		logger.configure(config.logging);
		if (!process.argv.includes('--supervised')) {
			logBootDiagnostics(role, config.logging);
		}
		shutdownMs = config.processes.shutdownTimeoutMs;
		if (stopping) {
			await finish();
			return;
		}

		clearTimeout(startup);
		startup = setTimeout(() => {
			logger.error('startup.timeout');
			process.exit(1);
		}, config.processes.startupTimeoutMs);

		running = await start(config);
		void running.failure?.then(error => {
			logger.error('runtime.failed', { error });
			stop(true);
		});
		// 起動中に発生済みの障害も、readyを通知する前に停止経路へ渡す。
		await Promise.resolve();
		clearTimeout(startup);
		// 起動中の停止要求でも start 自体は中断できない。返ってきたリソースを閉じ、ready は出さない。
		if (stopping) {
			await finish();
		} else {
			logger.info('process.ready');
			if (process.send) {
				await new Promise<void>((resolve, reject) => {
					process.send!({ type: 'ready', role }, (error) => {
						if (error) {
							reject(error);
						} else {
							resolve();
						}
					});
				});
			}
		}
	} catch (error) {
		failed = true;
		logger.error('startup.failed', { error });
		stop(true);
		await finish();
	}

	await completed;
}
