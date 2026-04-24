/**
 * IndexedDB-based video blob storage + directory handle for silent file saving.
 * Works in all extension contexts: service worker, offscreen document, extension pages.
 * Exposes `VideoStore` on globalThis/self/window.
 */
(() => {
	const DB_NAME = "PostmortemVideos";
	const OLD_DB_NAME = "InvivCordVideos";
	const DB_VERSION = 2;
	const STORE_NAME = "videos";
	const CONFIG_STORE = "config";

	let migrationPromise = null;

	function rawOpen(name, version) {
		return new Promise((resolve, reject) => {
			const request = indexedDB.open(name, version);
			request.onupgradeneeded = (event) => {
				const db = event.target.result;
				if (!db.objectStoreNames.contains(STORE_NAME)) {
					db.createObjectStore(STORE_NAME, { keyPath: "sessionId" });
				}
				if (!db.objectStoreNames.contains(CONFIG_STORE)) {
					db.createObjectStore(CONFIG_STORE, { keyPath: "key" });
				}
			};
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
			request.onblocked = () => reject(new Error("DB blocked"));
		});
	}

	async function migrateFromOld() {
		// Check if old DB exists by opening it; if it had no data we still delete it.
		let oldDb;
		try {
			oldDb = await rawOpen(OLD_DB_NAME, DB_VERSION);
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

		// Read all records from old DB
		const records = await new Promise((resolve, reject) => {
			const tx = oldDb.transaction([STORE_NAME, CONFIG_STORE], "readonly");
			const out = { videos: [], config: [] };
			tx.objectStore(STORE_NAME).getAll().onsuccess = (e) => {
				out.videos = e.target.result || [];
			};
			if (oldDb.objectStoreNames.contains(CONFIG_STORE)) {
				tx.objectStore(CONFIG_STORE).getAll().onsuccess = (e) => {
					out.config = e.target.result || [];
				};
			}
			tx.oncomplete = () => resolve(out);
			tx.onerror = () => reject(tx.error);
		}).catch(() => ({ videos: [], config: [] }));
		oldDb.close();

		if (records.videos.length || records.config.length) {
			const newDb = await rawOpen(DB_NAME, DB_VERSION);
			await new Promise((resolve, reject) => {
				const tx = newDb.transaction([STORE_NAME, CONFIG_STORE], "readwrite");
				for (const rec of records.videos) tx.objectStore(STORE_NAME).put(rec);
				for (const rec of records.config) tx.objectStore(CONFIG_STORE).put(rec);
				tx.oncomplete = () => resolve();
				tx.onerror = () => reject(tx.error);
			}).catch(() => {});
			newDb.close();
			console.log(
				`[VideoStore] Migrated ${records.videos.length} video(s) from ${OLD_DB_NAME} → ${DB_NAME}`,
			);
		}

		try {
			indexedDB.deleteDatabase(OLD_DB_NAME);
		} catch {}
	}

	function openDB() {
		if (!migrationPromise) {
			migrationPromise = migrateFromOld().catch((err) => {
				console.warn("[VideoStore] Migration failed:", err);
			});
		}
		return migrationPromise.then(() => rawOpen(DB_NAME, DB_VERSION));
	}

	/**
	 * Save a video blob for a session.
	 * @param {string} sessionId
	 * @param {Blob} blob - The video blob
	 * @param {string} mimeType - e.g. "video/webm;codecs=vp9"
	 */
	async function saveVideo(sessionId, blob, mimeType) {
		const db = await openDB();
		return new Promise((resolve, reject) => {
			const tx = db.transaction(STORE_NAME, "readwrite");
			const store = tx.objectStore(STORE_NAME);
			store.put({
				sessionId,
				blob,
				mimeType: mimeType || "video/webm",
				size: blob.size,
				savedAt: Date.now(),
			});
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

	/**
	 * Get a video record for a session.
	 * @param {string} sessionId
	 * @returns {Promise<{sessionId: string, blob: Blob, mimeType: string, size: number, savedAt: number} | null>}
	 */
	async function getVideo(sessionId) {
		const db = await openDB();
		return new Promise((resolve, reject) => {
			const tx = db.transaction(STORE_NAME, "readonly");
			const store = tx.objectStore(STORE_NAME);
			const request = store.get(sessionId);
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

	/**
	 * Delete a video record for a session.
	 * @param {string} sessionId
	 */
	async function deleteVideo(sessionId) {
		const db = await openDB();
		return new Promise((resolve, reject) => {
			const tx = db.transaction(STORE_NAME, "readwrite");
			const store = tx.objectStore(STORE_NAME);
			store.delete(sessionId);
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

	/**
	 * Check if a video exists for a session.
	 * @param {string} sessionId
	 * @returns {Promise<boolean>}
	 */
	async function hasVideo(sessionId) {
		const record = await getVideo(sessionId);
		return !!record;
	}

	// Expose globally for all contexts
	const api = {
		saveVideo,
		getVideo,
		deleteVideo,
		hasVideo,
	};

	if (typeof globalThis !== "undefined") {
		globalThis.VideoStore = api;
	}
	if (typeof self !== "undefined") {
		self.VideoStore = api;
	}
})();
