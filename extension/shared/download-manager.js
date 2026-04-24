/**
 * Download manager for saving session files to a user-chosen directory.
 * Uses File System Access API via FileStore for direct file writes.
 * No ZIP, no chrome.downloads — files are saved individually to disk.
 * Exposes `DownloadManager` on globalThis.
 */
(() => {
	/**
	 * Save session files (video + report + JSON) to the configured directory.
	 * @param {object} opts
	 * @param {string} opts.sessionId - Session identifier
	 * @param {Blob|null} opts.videoBlob - Video blob (null if no video)
	 * @param {string} opts.reportHtml - Standalone report HTML string
	 * @param {object} opts.sessionJson - Session data object
	 * @param {number} [opts.timestamp] - Session start time for folder naming
	 * @param {function} [opts.onProgress] - Callback(completed, total, filename)
	 * @returns {Promise<{success: boolean, folderName: string, error?: string}>}
	 */
	async function saveSessionFiles(opts) {
		const {
			sessionId,
			videoBlob,
			reportHtml,
			sessionJson,
			timestamp,
			onProgress,
		} = opts;

		try {
			const result = await FileStore.saveSession({
				sessionId,
				videoBlob,
				reportHtml,
				sessionJson,
				timestamp,
			});

			if (!result.success) {
				return { success: false, folderName: "", error: result.error };
			}

			if (onProgress) onProgress(1, 1, result.folderName);

			console.log(
				"[DownloadManager] Session saved to folder:",
				result.folderName,
			);
			return { success: true, folderName: result.folderName };
		} catch (err) {
			console.error("[DownloadManager] Save error:", err);
			return { success: false, folderName: "", error: err.message };
		}
	}

	const api = { saveSessionFiles };

	if (typeof globalThis !== "undefined") globalThis.DownloadManager = api;
	if (typeof self !== "undefined") self.DownloadManager = api;
})();
