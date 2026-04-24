/**
 * Onboarding state management via chrome.storage.local.
 * Tracks whether user has completed the folder selection setup.
 * Directory handle is stored separately in FileStore (IndexedDB).
 * Exposes `OnboardingStore` on globalThis.
 */
(() => {
	const STORAGE_KEY = "onboarding";
	const CURRENT_VERSION = 2;

	const DEFAULTS = {
		version: CURRENT_VERSION,
		completed: false,
		completedAt: null,
	};

	/** Get onboarding state. Returns defaults if not set. */
	async function get() {
		const result = await chrome.storage.local.get(STORAGE_KEY);
		const state = result[STORAGE_KEY] || {};

		// Force re-onboarding if version mismatch
		if (state.completed && state.version !== CURRENT_VERSION) {
			return { ...DEFAULTS };
		}

		return { ...DEFAULTS, ...state };
	}

	/** Update onboarding state (partial merge). */
	async function set(updates) {
		const current = await get();
		const merged = { ...current, ...updates };
		await chrome.storage.local.set({ [STORAGE_KEY]: merged });
		return merged;
	}

	/** Mark onboarding as complete. */
	async function complete() {
		return set({
			version: CURRENT_VERSION,
			completed: true,
			completedAt: new Date().toISOString(),
		});
	}

	/** Reset onboarding (force re-run). */
	async function reset() {
		await chrome.storage.local.set({ [STORAGE_KEY]: DEFAULTS });
		return DEFAULTS;
	}

	/** Check if onboarding is completed and current version. */
	async function isCompleted() {
		const state = await get();
		return state.completed && state.version === CURRENT_VERSION;
	}

	const api = {
		get,
		set,
		complete,
		reset,
		isCompleted,
		DEFAULTS,
	};

	if (typeof globalThis !== "undefined") globalThis.OnboardingStore = api;
	if (typeof self !== "undefined") self.OnboardingStore = api;
})();
