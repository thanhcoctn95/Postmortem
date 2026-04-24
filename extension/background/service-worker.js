// ─── Service Worker (Background) ──────────────────────────
// Orchestrates recording session, captures API metadata, stores data

console.log("[SW] Service worker loaded");

// ─── Inline Utils (to avoid module issues) ─────────────────

function generateId() {
	return Date.now().toString(36) + Math.random().toString(36).substring(2, 9);
}

function getTimestamp() {
	const now = new Date();
	return now.toISOString().replace(/[:.]/g, "-").substring(0, 19);
}

// ─── Session State ─────────────────────────────────────────

let recordingState = {
	isRecording: false,
	sessionId: null,
	startTime: null,
	tabId: null,
	actions: [],
	apiRequests: [],
	pendingRequests: new Map(),
	videoStreamId: null, // Stream ID from tabCapture
	environment: null,
};

// Keep service worker alive during recording
let keepAliveInterval = null;

// ─── Offscreen Document Management ─────────────────────────

let offscreenCreated = false;

async function ensureOffscreenDocument() {
	if (offscreenCreated) return;

	try {
		// Check if offscreen document already exists
		const existingContexts = await chrome.runtime.getContexts({
			contextTypes: ["OFFSCREEN_DOCUMENT"],
		});
		if (existingContexts.length > 0) {
			offscreenCreated = true;
			return;
		}

		await chrome.offscreen.createDocument({
			url: "offscreen/offscreen.html",
			reasons: ["USER_MEDIA"],
			justification: "Recording tab video for bug report",
		});
		offscreenCreated = true;
		console.log("[SW] Offscreen document created");
	} catch (e) {
		console.error("[SW] Failed to create offscreen document:", e);
		throw e;
	}
}

async function closeOffscreenDocument() {
	if (!offscreenCreated) return;

	try {
		await chrome.offscreen.closeDocument();
		offscreenCreated = false;
		console.log("[SW] Offscreen document closed");
	} catch (e) {
		console.warn("[SW] Error closing offscreen document:", e.message);
		offscreenCreated = false;
	}
}

// ─── Video Management ──────────────────────────────────────

async function startVideoRecording(streamId, sessionId) {
	try {
		await ensureOffscreenDocument();

		const response = await chrome.runtime.sendMessage({
			type: "OFFSCREEN_START_VIDEO",
			streamId: streamId,
			sessionId: sessionId,
		});

		if (response && response.success) {
			console.log("[SW] Video recording started via offscreen");
			return true;
		}
		console.error("[SW] Offscreen failed to start video:", response?.error);
		return false;
	} catch (e) {
		console.error("[SW] startVideoRecording error:", e);
		return false;
	}
}

async function stopVideoRecording() {
	try {
		const response = await chrome.runtime.sendMessage({
			type: "OFFSCREEN_STOP_VIDEO",
		});

		if (response && response.success) {
			console.log("[SW] Video saved to IndexedDB, size:", response.size);
			return response; // { success, hasVideo, mimeType, size }
		}
		console.error("[SW] Offscreen failed to stop video:", response?.error);
		return null;
	} catch (e) {
		console.error("[SW] stopVideoRecording error:", e);
		return null;
	} finally {
		await closeOffscreenDocument();
	}
}

// downloadVideo function removed - video stored in IndexedDB, downloaded from report page

// ─── Recording Control ─────────────────────────────────────

async function startRecording(tabId, streamId) {
	if (recordingState.isRecording) {
		console.log("[SW] Already recording");
		return { success: false, error: "Already recording" };
	}

	recordingState = {
		isRecording: true,
		sessionId: generateId(),
		startTime: Date.now(),
		tabId: tabId,
		actions: [],
		apiRequests: [],
		pendingRequests: new Map(),
		videoStreamId: streamId || null,
	};

	// Keep service worker alive
	keepAliveInterval = setInterval(() => {
		console.debug("[SW] Keep alive ping");
	}, 20000);

	// Inject content script into the tab (in case it wasn't injected before)
	try {
		await chrome.scripting.executeScript({
			target: { tabId: tabId, allFrames: true },
			files: ["content/content-script.js"],
		});
		console.log("[SW] Content script injected");
	} catch (e) {
		console.warn("[SW] Content script injection:", e.message);
	}

	// Start video recording if stream ID provided
	if (streamId) {
		const videoStarted = await startVideoRecording(
			streamId,
			recordingState.sessionId,
		);
		if (!videoStarted) {
			console.warn(
				"[SW] Video recording failed to start, continuing without video",
			);
			recordingState.videoStreamId = null;
		}
	}

	// Get tab info
	try {
		const tab = await chrome.tabs.get(tabId);
		recordingState.initialUrl = tab.url;
		recordingState.initialTitle = tab.title;

		recordingState.actions.push({
			type: "pageload",
			timestamp: Date.now(),
			relativeTime: 0,
			pageUrl: tab.url,
			pageTitle: tab.title,
		});
	} catch (e) {
		console.error("[SW] Failed to get tab info:", e);
	}

	// Capture environment info from content script
	try {
		const envResp = await chrome.tabs.sendMessage(tabId, {
			type: "GET_ENVIRONMENT",
		});
		if (envResp && envResp.environment) {
			recordingState.environment = envResp.environment;
			console.log(
				"[SW] Environment captured:",
				envResp.environment.browser,
				envResp.environment.os,
			);
		}
	} catch (e) {
		console.warn("[SW] Failed to capture environment:", e.message);
	}

	// Update badge
	chrome.action.setBadgeText({ text: "REC" });
	chrome.action.setBadgeBackgroundColor({ color: "#ef4444" });

	console.log(
		"[SW] Recording started, session:",
		recordingState.sessionId,
		"video:",
		!!streamId,
	);
	return { success: true, sessionId: recordingState.sessionId };
}

async function stopRecording() {
	if (!recordingState.isRecording) {
		console.log("[SW] Not recording");
		return { success: false, error: "Not recording" };
	}

	// Clear keep-alive interval
	if (keepAliveInterval) {
		clearInterval(keepAliveInterval);
		keepAliveInterval = null;
	}

	// Stop video recording if active
	let hasVideo = false;
	let videoSize = 0;
	if (recordingState.videoStreamId) {
		console.log("[SW] Stopping video recording...");
		const videoResult = await stopVideoRecording();
		if (videoResult && videoResult.success && videoResult.hasVideo) {
			hasVideo = true;
			videoSize = videoResult.size || 0;
		}
	}

	// Get network data from content script (primary source)
	const contentNetworkEntries = await getNetworkDataFromContentScript(
		recordingState.tabId,
	);

	// Flush any pending webRequest entries (started but not yet completed)
	for (const [requestId, req] of recordingState.pendingRequests) {
		req.status = req.status || 0;
		req.statusLine = req.statusLine || "pending";
		recordingState.apiRequests.push(req);
	}
	recordingState.pendingRequests.clear();

	// Merge content script entries with webRequest entries
	const webRequestCount = recordingState.apiRequests.length;
	const mergedApiRequests = mergeNetworkData(
		recordingState.apiRequests,
		contentNetworkEntries,
		recordingState.startTime,
	);

	// Clear content script buffer
	try {
		await chrome.tabs.sendMessage(
			recordingState.tabId,
			{ type: "CLEAR_NETWORK_DATA" },
			{ frameId: 0 },
		);
	} catch {
		// Tab might be closed, ignore
	}

	const session = {
		id: recordingState.sessionId,
		startTime: recordingState.startTime,
		endTime: Date.now(),
		duration: Date.now() - recordingState.startTime,
		tabId: recordingState.tabId,
		initialUrl: recordingState.initialUrl,
		initialTitle: recordingState.initialTitle,
		environment: recordingState.environment || null,
		actions: recordingState.actions,
		apiRequests: mergedApiRequests,
		hasVideo: hasVideo,
		videoSize: videoSize,
	};

	// Reset state
	recordingState = {
		isRecording: false,
		sessionId: null,
		startTime: null,
		tabId: null,
		actions: [],
		apiRequests: [],
		pendingRequests: new Map(),
		videoStreamId: null,
		environment: null,
	};

	// Update badge
	chrome.action.setBadgeText({ text: "" });

	console.log(
		"[SW] Recording stopped, actions:",
		session.actions.length,
		"apiRequests:",
		session.apiRequests.length,
		"(webRequest:",
		webRequestCount,
		"+ content:",
		contentNetworkEntries.length,
		") hasVideo:",
		hasVideo,
	);
	return { success: true, session };
}

function getRecordingStatus() {
	return {
		isRecording: recordingState.isRecording,
		sessionId: recordingState.sessionId,
		startTime: recordingState.startTime,
		duration: recordingState.isRecording
			? Date.now() - recordingState.startTime
			: 0,
		actionCount: recordingState.actions.length,
		apiRequestCount: recordingState.apiRequests.length,
	};
}

// ─── DOM Event Handling ────────────────────────────────────

function handleDomEvent(data, sender) {
	if (!recordingState.isRecording) return;

	if (recordingState.tabId && sender.tab?.id !== recordingState.tabId) {
		return;
	}

	const relativeTime = Date.now() - recordingState.startTime;

	const action = {
		type: data.eventType,
		timestamp: data.timestamp,
		relativeTime,
		...data,
	};

	delete action.eventType;

	recordingState.actions.push(action);
	console.debug(
		"[SW] Action recorded:",
		action.type,
		"total:",
		recordingState.actions.length,
	);
}

// ─── API Request Tracking ──────────────────────────────────

function getRequestCategory(type) {
	const categoryMap = {
		main_frame: "Doc",
		sub_frame: "Doc",
		stylesheet: "CSS",
		script: "JS",
		image: "Img",
		font: "Font",
		xmlhttprequest: "Fetch/XHR",
		ping: "Fetch/XHR",
		media: "Media",
		websocket: "Socket",
		webtransport: "Socket",
		webbundle: "Other",
		other: "Other",
	};
	return categoryMap[type] || "Other";
}

function shouldCaptureRequest(details) {
	if (
		details.url.startsWith("chrome://") ||
		details.url.startsWith("chrome-extension://") ||
		details.url.startsWith("moz-extension://") ||
		details.url.startsWith("about:") ||
		details.url.startsWith("data:")
	) {
		return false;
	}
	return true;
}

function setupWebRequestListeners() {
	chrome.webRequest.onBeforeRequest.addListener(
		(details) => {
			if (!recordingState.isRecording) return;
			if (recordingState.tabId && details.tabId !== recordingState.tabId)
				return;
			if (!shouldCaptureRequest(details)) return;

			let name = "";
			try {
				const url = new URL(details.url);
				name =
					url.pathname.split("/").filter(Boolean).pop() ||
					url.pathname ||
					url.hostname;
			} catch {
				name = details.url.substring(0, 50);
			}

			const request = {
				id: details.requestId,
				method: details.method,
				url: details.url,
				name: name,
				type: getRequestCategory(details.type),
				rawType: details.type,
				tabId: details.tabId,
				frameId: details.frameId,
				timestamp: details.timeStamp,
				relativeTime: details.timeStamp - recordingState.startTime,
			};

			recordingState.pendingRequests.set(details.requestId, request);
		},
		{ urls: ["<all_urls>"] },
	);

	chrome.webRequest.onCompleted.addListener(
		(details) => {
			if (!recordingState.isRecording) return;

			const request = recordingState.pendingRequests.get(details.requestId);
			if (!request) return;

			request.status = details.statusCode;
			request.statusLine = details.statusLine;
			request.duration = details.timeStamp - request.timestamp;
			request.fromCache = details.fromCache;

			try {
				request.domain = new URL(details.url).hostname;
			} catch {
				request.domain = "";
			}

			recordingState.apiRequests.push(request);
			recordingState.pendingRequests.delete(details.requestId);
		},
		{ urls: ["<all_urls>"] },
	);

	chrome.webRequest.onErrorOccurred.addListener(
		(details) => {
			if (!recordingState.isRecording) return;

			const request = recordingState.pendingRequests.get(details.requestId);
			if (!request) return;

			request.status = 0;
			request.error = details.error;
			request.duration = details.timeStamp - request.timestamp;

			try {
				request.domain = new URL(details.url).hostname;
			} catch {
				request.domain = "";
			}

			recordingState.apiRequests.push(request);
			recordingState.pendingRequests.delete(details.requestId);
		},
		{ urls: ["<all_urls>"] },
	);
}

// ─── History Storage ───────────────────────────────────────

async function saveSession(session) {
	try {
		const { recordings = [] } = await chrome.storage.local.get("recordings");

		const entry = {
			id: session.id,
			title: session.initialTitle || "Recording " + getTimestamp(),
			url: session.initialUrl,
			duration: session.duration,
			durationFormatted: formatDurationMs(session.duration),
			actionCount: session.actions.length,
			apiRequestCount: session.apiRequests.length,
			hasVideo: session.hasVideo || false,
			videoSize: session.videoSize || 0,
			createdAt: new Date(session.startTime).toISOString(),
		};

		recordings.unshift(entry);

		if (recordings.length > 50) {
			recordings.splice(50);
		}

		await chrome.storage.local.set({ recordings });

		await chrome.storage.local.set({
			[`session_${session.id}`]: {
				...session,
				savedAt: Date.now(),
			},
		});

		console.log("[SW] Session saved:", session.id);
		return { success: true, entry };
	} catch (e) {
		console.error("[SW] Failed to save session:", e);
		return { success: false, error: e.message };
	}
}

async function getHistory() {
	const { recordings = [] } = await chrome.storage.local.get("recordings");
	return recordings;
}

async function getSession(sessionId) {
	const result = await chrome.storage.local.get(`session_${sessionId}`);
	return result[`session_${sessionId}`] || null;
}

async function deleteSession(sessionId) {
	try {
		const { recordings = [] } = await chrome.storage.local.get("recordings");
		const filtered = recordings.filter((r) => r.id !== sessionId);
		await chrome.storage.local.set({ recordings: filtered });

		await chrome.storage.local.remove(`session_${sessionId}`);

		console.log("[SW] Session deleted:", sessionId);
		return { success: true };
	} catch (e) {
		console.error("[SW] Failed to delete session:", e);
		return { success: false, error: e.message };
	}
}

// ─── Settings Management ───────────────────────────────────

async function getSettings() {
	const { settings = {} } = await chrome.storage.local.get("settings");
	return {
		videoFolder: settings.videoFolder || "Postmortem",
		captureVideo: settings.captureVideo !== false,
		captureApi: settings.captureApi !== false,
		...settings,
	};
}

async function updateSettings(updates) {
	const current = await getSettings();
	const newSettings = { ...current, ...updates };
	await chrome.storage.local.set({ settings: newSettings });
	console.log("[SW] Settings updated:", newSettings);
	return newSettings;
}

// ─── Network Data Merge ────────────────────────────────────

function mergeNetworkData(webRequestEntries, contentEntries, startTime) {
	// Content script entries are the primary source (reliable, always captured)
	// webRequest entries provide method enrichment

	const merged = [];
	const TIME_THRESHOLD = 2000; // 2s match window
	const webRequestUsed = new Set();

	for (const entry of contentEntries) {
		// Only include entries that happened during recording
		if (entry.timestamp < startTime) continue;

		// Find matching webRequest entry (same URL, close timestamp)
		let bestMatch = -1;
		let bestDiff = Infinity;
		for (let i = 0; i < webRequestEntries.length; i++) {
			if (webRequestUsed.has(i)) continue;
			const wr = webRequestEntries[i];
			if (wr.url === entry.url) {
				const diff = Math.abs((wr.timestamp || 0) - entry.timestamp);
				if (diff < TIME_THRESHOLD && diff < bestDiff) {
					bestMatch = i;
					bestDiff = diff;
				}
			}
		}

		if (bestMatch >= 0) {
			const wr = webRequestEntries[bestMatch];
			// Enrich with webRequest data
			if (!entry.method || entry.method === "") entry.method = wr.method;
			if (!entry.status && wr.status) entry.status = wr.status;
			if (wr.statusLine) entry.statusLine = wr.statusLine;
			if (wr.fromCache) entry.fromCache = wr.fromCache;
			webRequestUsed.add(bestMatch);
		}

		entry.relativeTime = entry.timestamp - startTime;
		entry.id = generateId();
		merged.push(entry);
	}

	// Add any webRequest entries not matched by content script
	for (let i = 0; i < webRequestEntries.length; i++) {
		if (webRequestUsed.has(i)) continue;
		const wr = webRequestEntries[i];
		wr.id = wr.id || generateId();
		merged.push(wr);
	}

	// Sort chronologically
	merged.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
	return merged;
}

async function getNetworkDataFromContentScript(tabId) {
	try {
		const response = await chrome.tabs.sendMessage(
			tabId,
			{ type: "GET_NETWORK_DATA" },
			{ frameId: 0 },
		);
		if (response && response.entries) {
			console.log(
				"[SW] Got",
				response.entries.length,
				"network entries from content script",
			);
			return response.entries;
		}
		console.warn("[SW] Content script returned no entries");
		return [];
	} catch (e) {
		console.warn(
			"[SW] Failed to get network data from content script:",
			e.message,
		);
		return [];
	}
}

// ─── Utility ───────────────────────────────────────────────

function formatDurationMs(ms) {
	const seconds = Math.floor(ms / 1000);
	const mins = Math.floor(seconds / 60);
	const secs = seconds % 60;
	return `${mins}:${secs.toString().padStart(2, "0")}`;
}

// ─── Message Handling ──────────────────────────────────────

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
	// Ignore offscreen messages (handled by offscreen document)
	if (message.type && message.type.startsWith("OFFSCREEN_")) return;

	console.debug("[SW] Message received:", message.type);

	switch (message.type) {
		case "START_RECORDING":
			startRecording(message.tabId, message.streamId).then(sendResponse);
			return true;

		case "STOP_RECORDING":
			stopRecording().then((result) => {
				if (result.success && result.session) {
					saveSession(result.session).then(() => {
						sendResponse(result);
					});
				} else {
					sendResponse(result);
				}
			});
			return true;

		case "GET_STATUS":
			sendResponse(getRecordingStatus());
			break;

		case "DOM_EVENT":
			handleDomEvent(message.data, sender);
			sendResponse({ received: true });
			break;

		case "GET_HISTORY":
			getHistory().then(sendResponse);
			return true;

		case "GET_SESSION":
			getSession(message.sessionId).then(sendResponse);
			return true;

		case "DELETE_SESSION":
			deleteSession(message.sessionId).then(sendResponse);
			return true;

		case "SAVE_SESSION":
			saveSession(message.session).then(sendResponse);
			return true;

		case "GET_SETTINGS":
			getSettings().then(sendResponse);
			return true;

		case "UPDATE_SETTINGS":
			updateSettings(message.settings).then(sendResponse);
			return true;

		default:
			console.warn("[SW] Unknown message type:", message.type);
			sendResponse({ error: "Unknown message type" });
	}
});

// ─── Initialization ────────────────────────────────────────

setupWebRequestListeners();
console.log("[SW] Service worker initialized");
