/**
 * File System Access API based storage.
 * Uses a user-chosen directory to save/load session files (video, report, JSON).
 * DirectoryHandle is persisted in IndexedDB to survive browser restarts.
 *
 * Usage:
 *   await FileStore.pickDirectory()       // onboarding: user picks folder
 *   await FileStore.hasDirectory()        // check if folder is configured
 *   await FileStore.saveSession(...)      // save video + report + json
 *   await FileStore.loadVideo(sessionId)  // load video.webm as Blob
 *   await FileStore.loadSession(sessionId)// load session.json
 *   await FileStore.listSessions()        // list all session folders
 *   await FileStore.deleteSession(id)     // delete a session folder
 */
(() => {
	const DB_NAME = "PostmortemFileStore";
	const OLD_DB_NAME = "InvivCordFileStore";
	const DB_VERSION = 1;
	const STORE_NAME = "handles";
	const DIR_KEY = "rootDirectory";

	// ─── IndexedDB for DirectoryHandle persistence ───

	let migrationPromise = null;

	function rawOpen(name) {
		return new Promise((resolve, reject) => {
			const request = indexedDB.open(name, DB_VERSION);
			request.onupgradeneeded = (event) => {
				const db = event.target.result;
				if (!db.objectStoreNames.contains(STORE_NAME)) {
					db.createObjectStore(STORE_NAME);
				}
			};
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
			request.onblocked = () => reject(new Error("DB blocked"));
		});
	}

	async function migrateFromOld() {
		let oldDb;
		try {
			oldDb = await rawOpen(OLD_DB_NAME);
		} catch {
			return;
		}
		if (!oldDb.objectStoreNames.contains(STORE_NAME)) {
			oldDb.close();
			try {
				indexedDB.deleteDatabase(OLD_DB_NAME);
			} catch {}
			return;
		}

		const handle = await new Promise((resolve) => {
			const tx = oldDb.transaction(STORE_NAME, "readonly");
			const req = tx.objectStore(STORE_NAME).get(DIR_KEY);
			req.onsuccess = () => resolve(req.result || null);
			req.onerror = () => resolve(null);
		});
		oldDb.close();

		if (handle) {
			const newDb = await rawOpen(DB_NAME);
			await new Promise((resolve, reject) => {
				const tx = newDb.transaction(STORE_NAME, "readwrite");
				tx.objectStore(STORE_NAME).put(handle, DIR_KEY);
				tx.oncomplete = () => resolve();
				tx.onerror = () => reject(tx.error);
			}).catch(() => {});
			newDb.close();
			console.log(
				`[FileStore] Migrated directory handle from ${OLD_DB_NAME} → ${DB_NAME}`,
			);
		}

		try {
			indexedDB.deleteDatabase(OLD_DB_NAME);
		} catch {}
	}

	function openDB() {
		if (!migrationPromise) {
			migrationPromise = migrateFromOld().catch((err) => {
				console.warn("[FileStore] Migration failed:", err);
			});
		}
		return migrationPromise.then(() => rawOpen(DB_NAME));
	}

	async function saveHandle(handle) {
		const db = await openDB();
		return new Promise((resolve, reject) => {
			const tx = db.transaction(STORE_NAME, "readwrite");
			tx.objectStore(STORE_NAME).put(handle, DIR_KEY);
			tx.oncomplete = () => {
				db.close();
				resolve();
			};
			tx.onerror = () => {
				db.close();
				reject(tx.error);
			};
		});
	}

	async function loadHandle() {
		const db = await openDB();
		return new Promise((resolve, reject) => {
			const tx = db.transaction(STORE_NAME, "readonly");
			const request = tx.objectStore(STORE_NAME).get(DIR_KEY);
			request.onsuccess = () => {
				db.close();
				resolve(request.result || null);
			};
			request.onerror = () => {
				db.close();
				reject(request.error);
			};
		});
	}

	// ─── Directory Handle Management ───

	/**
	 * Prompt user to pick a directory. Call during onboarding.
	 * @returns {Promise<{name: string}>} Directory info
	 */
	async function pickDirectory() {
		const handle = await window.showDirectoryPicker({
			mode: "readwrite",
			startIn: "documents",
		});
		await saveHandle(handle);
		console.log("[FileStore] Directory selected:", handle.name);
		return { name: handle.name };
	}

	/**
	 * Get the stored DirectoryHandle, verifying permission.
	 * @param {boolean} requestPermission - If true, prompt user for permission if needed
	 * @returns {Promise<FileSystemDirectoryHandle|null>}
	 */
	async function getDirectory(requestPermission = false) {
		const handle = await loadHandle();
		if (!handle) return null;

		// Verify we still have permission
		const opts = { mode: "readwrite" };
		if ((await handle.queryPermission(opts)) === "granted") {
			return handle;
		}

		if (requestPermission) {
			const result = await handle.requestPermission(opts);
			if (result === "granted") return handle;
		}

		return null;
	}

	/**
	 * Check if a directory is configured and accessible.
	 */
	async function hasDirectory() {
		const handle = await getDirectory(false);
		return !!handle;
	}

	/**
	 * Get the directory name (for display).
	 */
	async function getDirectoryName() {
		const handle = await loadHandle();
		return handle ? handle.name : null;
	}

	// ─── Session File Operations ───

	/**
	 * Generate a session folder name from session data.
	 */
	function getSessionFolderName(sessionId, timestamp) {
		const date = new Date(timestamp || Date.now());
		const ts = date.toISOString().replace(/[:.]/g, "-").slice(0, 19);
		return `session-${ts}`;
	}

	/**
	 * Get or create a session subfolder.
	 * @param {FileSystemDirectoryHandle} rootDir
	 * @param {string} folderName
	 * @returns {Promise<FileSystemDirectoryHandle>}
	 */
	async function getSessionFolder(rootDir, folderName) {
		return rootDir.getDirectoryHandle(folderName, { create: true });
	}

	/**
	 * Write a file to a directory.
	 */
	async function writeFile(dirHandle, filename, content) {
		const fileHandle = await dirHandle.getFileHandle(filename, {
			create: true,
		});
		const writable = await fileHandle.createWritable();
		await writable.write(content);
		await writable.close();
	}

	/**
	 * Read a file from a directory.
	 * @returns {Promise<File|null>}
	 */
	async function readFile(dirHandle, filename) {
		try {
			const fileHandle = await dirHandle.getFileHandle(filename);
			return await fileHandle.getFile();
		} catch {
			return null;
		}
	}

	/**
	 * Save a complete session (video + report + JSON) to the folder.
	 * @param {object} params
	 * @param {string} params.sessionId
	 * @param {Blob|null} params.videoBlob
	 * @param {string} params.reportHtml
	 * @param {object} params.sessionJson
	 * @param {number} params.timestamp - Session start time
	 * @returns {Promise<{success: boolean, folderName: string, error?: string}>}
	 */
	async function saveSession({
		sessionId,
		videoBlob,
		reportHtml,
		sessionJson,
		timestamp,
	}) {
		const rootDir = await getDirectory(true);
		if (!rootDir) {
			return {
				success: false,
				error: "No directory access. Please re-select folder.",
			};
		}

		const folderName = getSessionFolderName(sessionId, timestamp);

		try {
			const sessionDir = await getSessionFolder(rootDir, folderName);

			// Save session.json (include folderName for mapping)
			const jsonWithMeta = {
				...sessionJson,
				_meta: {
					folderName,
					sessionId,
					savedAt: new Date().toISOString(),
				},
			};
			await writeFile(
				sessionDir,
				"session.json",
				JSON.stringify(jsonWithMeta, null, 2),
			);

			// Save video.webm
			if (videoBlob) {
				await writeFile(sessionDir, "video.webm", videoBlob);
			}

			// Save report.html
			if (reportHtml) {
				await writeFile(sessionDir, "report.html", reportHtml);
			}

			console.log("[FileStore] Session saved to folder:", folderName);
			return { success: true, folderName };
		} catch (err) {
			console.error("[FileStore] saveSession error:", err);
			return { success: false, error: err.message };
		}
	}

	/**
	 * Load video blob for a session.
	 * @param {string} folderName - The session folder name
	 * @returns {Promise<{blob: Blob, mimeType: string}|null>}
	 */
	async function loadVideo(folderName) {
		const rootDir = await getDirectory(true);
		if (!rootDir) return null;

		try {
			const sessionDir = await rootDir.getDirectoryHandle(folderName);
			const file = await readFile(sessionDir, "video.webm");
			if (!file) return null;
			return { blob: file, mimeType: file.type || "video/webm" };
		} catch {
			return null;
		}
	}

	/**
	 * Load session.json for a session.
	 * @param {string} folderName
	 * @returns {Promise<object|null>}
	 */
	async function loadSessionJson(folderName) {
		const rootDir = await getDirectory(true);
		if (!rootDir) return null;

		try {
			const sessionDir = await rootDir.getDirectoryHandle(folderName);
			const file = await readFile(sessionDir, "session.json");
			if (!file) return null;
			const text = await file.text();
			return JSON.parse(text);
		} catch {
			return null;
		}
	}

	/**
	 * List all session folders in the root directory.
	 * @returns {Promise<string[]>} Array of folder names sorted newest first
	 */
	async function listSessions() {
		const rootDir = await getDirectory(false);
		if (!rootDir) return [];

		const folders = [];
		try {
			for await (const [name, handle] of rootDir.entries()) {
				if (handle.kind === "directory" && name.startsWith("session-")) {
					folders.push(name);
				}
			}
		} catch {
			return [];
		}

		// Sort newest first (folder names contain timestamp)
		return folders.sort().reverse();
	}

	/**
	 * Delete a session folder and all its contents.
	 * @param {string} folderName
	 */
	async function deleteSession(folderName) {
		const rootDir = await getDirectory(true);
		if (!rootDir) return;

		try {
			await rootDir.removeEntry(folderName, { recursive: true });
			console.log("[FileStore] Deleted session folder:", folderName);
		} catch (err) {
			console.warn("[FileStore] Failed to delete folder:", folderName, err);
		}
	}

	/**
	 * Check if the directory permission needs re-granting (after browser restart).
	 * @returns {Promise<"granted"|"prompt"|"no-handle">}
	 */
	async function checkPermission() {
		const handle = await loadHandle();
		if (!handle) return "no-handle";
		const result = await handle.queryPermission({ mode: "readwrite" });
		return result; // "granted" or "prompt"
	}

	/**
	 * Request permission for the stored directory.
	 * Must be called from a user gesture (e.g., button click).
	 * @returns {Promise<boolean>}
	 */
	async function requestPermission() {
		const handle = await loadHandle();
		if (!handle) return false;
		const result = await handle.requestPermission({ mode: "readwrite" });
		return result === "granted";
	}

	// ─── Sync: scan all session folders and return their metadata ───

	/**
	 * Scan all session-* folders, read session.json from each,
	 * and return an array of session data objects.
	 * Used to sync folder contents back into chrome.storage.
	 * @returns {Promise<Array<{folderName: string, session: object}>>}
	 */
	async function scanAllSessions() {
		const rootDir = await getDirectory(false);
		if (!rootDir) return [];

		const results = [];
		try {
			for await (const [name, handle] of rootDir.entries()) {
				if (handle.kind !== "directory" || !name.startsWith("session-"))
					continue;
				try {
					const file = await readFile(handle, "session.json");
					if (!file) continue;
					const text = await file.text();
					const json = JSON.parse(text);
					results.push({ folderName: name, session: json });
				} catch {
					// skip folders without valid session.json
				}
			}
		} catch {
			return [];
		}

		return results;
	}

	/**
	 * Rename a session folder by copying all files to a new folder name.
	 * File System Access API has no rename — must copy + delete.
	 * @param {string} oldFolderName
	 * @param {string} newFolderName
	 * @returns {Promise<{success: boolean, error?: string}>}
	 */
	async function renameSession(oldFolderName, newFolderName) {
		const rootDir = await getDirectory(true);
		if (!rootDir) return { success: false, error: "No directory access" };

		try {
			const oldDir = await rootDir.getDirectoryHandle(oldFolderName);
			const newDir = await rootDir.getDirectoryHandle(newFolderName, {
				create: true,
			});

			// Copy all files from old to new
			for await (const [name, handle] of oldDir.entries()) {
				if (handle.kind === "file") {
					const file = await handle.getFile();
					await writeFile(newDir, name, await file.arrayBuffer());
				}
			}

			// Update session.json _meta.folderName inside new folder
			try {
				const jsonFile = await readFile(newDir, "session.json");
				if (jsonFile) {
					const json = JSON.parse(await jsonFile.text());
					if (json._meta) json._meta.folderName = newFolderName;
					await writeFile(
						newDir,
						"session.json",
						JSON.stringify(json, null, 2),
					);
				}
			} catch {
				/* non-critical */
			}

			// Delete old folder
			await rootDir.removeEntry(oldFolderName, { recursive: true });

			console.log(`[FileStore] Renamed ${oldFolderName} → ${newFolderName}`);
			return { success: true };
		} catch (err) {
			console.error("[FileStore] renameSession error:", err);
			return { success: false, error: err.message };
		}
	}

	const api = {
		pickDirectory,
		getDirectory,
		hasDirectory,
		getDirectoryName,
		saveSession,
		loadVideo,
		loadSessionJson,
		listSessions,
		deleteSession,
		scanAllSessions,
		renameSession,
		checkPermission,
		requestPermission,
	};

	if (typeof globalThis !== "undefined") globalThis.FileStore = api;
	if (typeof self !== "undefined") self.FileStore = api;
})();
