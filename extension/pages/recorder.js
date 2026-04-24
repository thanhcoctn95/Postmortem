// ─── Recorder Popup Script ─────────────────────────────────

// ─── State ─────────────────────────────────────────────────

let currentTab = null;
let timerInterval = null;
let statusInterval = null;
let recordingStartTime = null;

// ─── DOM Elements ──────────────────────────────────────────

const statusPanel = document.getElementById("status-panel");
const statusIndicator = document.getElementById("status-indicator");
const statusText = statusIndicator.querySelector(".status-text");
const timer = document.getElementById("timer");
const actionCount = document.getElementById("action-count");
const apiCount = document.getElementById("api-count");
const btnRecord = document.getElementById("btn-record");
const btnRecordText = document.getElementById("btn-record-text");
const btnHistory = document.getElementById("btn-history");
const optCaptureVideo = document.getElementById("opt-capture-video");
const optCaptureApi = document.getElementById("opt-capture-api");
const options = document.getElementById("options");
const tabTitle = document.getElementById("tab-title");
const tabUrl = document.getElementById("tab-url");
const tabFavicon = document.getElementById("tab-favicon");

// Settings elements (added dynamically or from HTML)
let settingsSection = null;

// ─── Initialization ────────────────────────────────────────

async function init() {
	console.log("[Recorder] Initializing...");

	// Check onboarding — redirect if not completed
	try {
		const onboarded = await OnboardingStore.isCompleted();
		if (!onboarded) {
			window.location.href = "onboarding.html";
			return;
		}
	} catch (err) {
		console.warn("[Recorder] Onboarding check failed:", err);
	}
	// Attach event listeners FIRST (before any async)
	btnRecord.addEventListener("click", toggleRecording);
	btnHistory.addEventListener("click", openHistory);

	// Create settings section
	await createSettingsUI();

	console.log("[Recorder] Event listeners attached");

	try {
		// Load settings
		const settings = await chrome.runtime.sendMessage({ type: "GET_SETTINGS" });
		if (settings) {
			applySettings(settings);
		}

		// Get current tab
		const [tab] = await chrome.tabs.query({
			active: true,
			currentWindow: true,
		});
		currentTab = tab;
		console.log("[Recorder] Current tab:", tab?.id, tab?.url);

		// Update tab info
		tabTitle.textContent = tab?.title || "Unknown";
		tabUrl.textContent = tab?.url || "";
		if (tab?.favIconUrl) {
			tabFavicon.innerHTML = `<img src="${tab.favIconUrl}" alt="">`;
		}

		// Get current recording status
		const status = await chrome.runtime.sendMessage({ type: "GET_STATUS" });
		console.log("[Recorder] Status:", status);
		updateUI(status);

		// If recording, start timer
		if (status.isRecording) {
			startTimer(status.startTime);
			startStatusPolling();
		}
	} catch (err) {
		console.error("[Recorder] Init error:", err);
	}
}

// ─── Settings UI ───────────────────────────────────────────

async function createSettingsUI() {
	// Get folder name from FileStore
	let savedFolder = "Not configured";
	try {
		if (typeof FileStore !== "undefined") {
			const dirName = await FileStore.getDirectoryName();
			if (dirName) savedFolder = dirName;
		}
	} catch (e) {
		/* ignore */
	}

	// Insert settings section after options
	settingsSection = document.createElement("div");
	settingsSection.id = "settings";
	settingsSection.className = "settings-section";
	settingsSection.innerHTML = `
		<div class="settings-header" id="settings-toggle">
			<span class="settings-icon">&#9881;</span>
			<span>Settings</span>
			<span class="settings-arrow" id="settings-arrow">&#9660;</span>
		</div>
		<div class="settings-body" id="settings-body" style="display: none;">
			<div class="setting-item">
				<label>Session auto-save</label>
				<small class="setting-hint" style="color: #22c55e">✅ Saves to ~/${savedFolder}/</small>
			</div>
			<button class="btn-save-settings" id="btn-save-settings">Save Settings</button>
			<button class="btn-save-settings" id="btn-rerun-setup" style="background: transparent; color: var(--color-text-secondary); border: 1px solid var(--color-border); margin-top: 4px;">🔧 Re-run Setup</button>
		</div>
	`;

	// Insert before footer or at end of popup body
	const footer = document.querySelector(".footer");
	if (footer) {
		footer.parentNode.insertBefore(settingsSection, footer);
	} else {
		document.querySelector(".popup-body")?.appendChild(settingsSection) ||
			document.body.appendChild(settingsSection);
	}

	// Settings toggle
	document.getElementById("settings-toggle").addEventListener("click", () => {
		const body = document.getElementById("settings-body");
		const arrow = document.getElementById("settings-arrow");
		const isHidden = body.style.display === "none";
		body.style.display = isHidden ? "block" : "none";
		arrow.innerHTML = isHidden ? "&#9650;" : "&#9660;";
	});

	// Save button
	document
		.getElementById("btn-save-settings")
		.addEventListener("click", saveSettings);

	// Re-run setup button
	document
		.getElementById("btn-rerun-setup")
		.addEventListener("click", async () => {
			await OnboardingStore.reset();
			window.location.href = "onboarding.html";
		});
}

function applySettings(settings) {
	if (settings.captureVideo !== undefined) {
		optCaptureVideo.checked = settings.captureVideo;
	}
	if (settings.captureApi !== undefined) {
		optCaptureApi.checked = settings.captureApi;
	}
}

async function saveSettings() {
	const settings = {
		captureVideo: optCaptureVideo.checked,
		captureApi: optCaptureApi.checked,
	};

	try {
		await chrome.runtime.sendMessage({ type: "UPDATE_SETTINGS", settings });
		const btn = document.getElementById("btn-save-settings");
		btn.textContent = "Saved!";
		setTimeout(() => {
			btn.textContent = "Save Settings";
		}, 1500);
	} catch (err) {
		console.error("[Recorder] Save settings error:", err);
	}
}

// ─── UI Helpers ────────────────────────────────────────────

function updateUI(status) {
	if (status.isRecording) {
		statusPanel.classList.add("recording");
		statusText.textContent = "Recording";
		btnRecord.classList.add("recording");
		btnRecordText.textContent = "Stop Recording";
		options.classList.add("hidden");
		if (settingsSection) settingsSection.classList.add("hidden");
	} else {
		statusPanel.classList.remove("recording");
		statusText.textContent = "Ready to record";
		btnRecord.classList.remove("recording");
		btnRecordText.textContent = "Start Recording";
		options.classList.remove("hidden");
		if (settingsSection) settingsSection.classList.remove("hidden");
	}

	// Update stats
	if (status.actionCount !== undefined) {
		actionCount.textContent = `${status.actionCount} actions`;
	}
	if (status.apiRequestCount !== undefined) {
		apiCount.textContent = `${status.apiRequestCount} requests`;
	}
}

function startTimer(startTime) {
	recordingStartTime = startTime || Date.now();
	updateTimerDisplay();
	timerInterval = setInterval(updateTimerDisplay, 1000);
}

function stopTimer() {
	if (timerInterval) {
		clearInterval(timerInterval);
		timerInterval = null;
	}
	timer.textContent = "00:00";
}

function updateTimerDisplay() {
	const elapsed = Date.now() - recordingStartTime;
	const seconds = Math.floor(elapsed / 1000);
	const mins = Math.floor(seconds / 60);
	const secs = seconds % 60;
	timer.textContent = `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
}

function startStatusPolling() {
	statusInterval = setInterval(async () => {
		try {
			const status = await chrome.runtime.sendMessage({ type: "GET_STATUS" });
			actionCount.textContent = `${status.actionCount} actions`;
			apiCount.textContent = `${status.apiRequestCount} requests`;
		} catch (err) {
			console.warn("[Recorder] Status polling error:", err);
		}
	}, 1000);
}

function stopStatusPolling() {
	if (statusInterval) {
		clearInterval(statusInterval);
		statusInterval = null;
	}
}

function openHistory() {
	chrome.tabs.create({
		url: chrome.runtime.getURL("pages/report.html"),
	});
}

// ─── Recording Control ─────────────────────────────────────

async function toggleRecording() {
	console.log("[Recorder] Toggle recording clicked");
	btnRecord.disabled = true;
	try {
		const status = await chrome.runtime.sendMessage({ type: "GET_STATUS" });

		if (status.isRecording) {
			await stopRecording();
		} else {
			await startRecording();
		}
	} catch (err) {
		console.error("[Recorder] Toggle error:", err);
		alert("Error: " + err.message);
	} finally {
		btnRecord.disabled = false;
	}
}

async function startRecording() {
	if (!currentTab) {
		console.error("[Recorder] No current tab");
		alert("No tab detected. Please try again.");
		return;
	}

	console.log(
		"[Recorder] Starting recording for tab:",
		currentTab.id,
		currentTab.url,
	);

	// Check if tab URL is recordable
	if (
		currentTab.url.startsWith("chrome://") ||
		currentTab.url.startsWith("chrome-extension://") ||
		currentTab.url.startsWith("about:")
	) {
		alert("Cannot record this page. Please open a regular website.");
		return;
	}

	// Get video stream ID if video capture is enabled
	let streamId = null;
	if (optCaptureVideo.checked) {
		try {
			streamId = await getTabCaptureStreamId();
			console.log("[Recorder] Got streamId:", streamId);
		} catch (err) {
			console.warn("[Recorder] Video capture unavailable:", err.message);
			// Continue without video
		}
	}

	// Send START_RECORDING to service worker (with stream ID for video)
	console.log("[Recorder] Sending START_RECORDING message...");
	const result = await chrome.runtime.sendMessage({
		type: "START_RECORDING",
		tabId: currentTab.id,
		streamId: streamId,
	});
	console.log("[Recorder] Result:", result);

	if (!result || !result.success) {
		console.error(
			"[Recorder] Failed to start:",
			result?.error || "No response",
		);
		alert(
			"Failed to start recording: " +
				(result?.error || "No response from service worker"),
		);
		return;
	}

	recordingStartTime = Date.now();
	startTimer(recordingStartTime);
	startStatusPolling();
	updateUI({ isRecording: true });
}

function getTabCaptureStreamId() {
	return new Promise((resolve, reject) => {
		chrome.tabCapture.getMediaStreamId({ targetTabId: currentTab.id }, (id) => {
			if (chrome.runtime.lastError) {
				reject(new Error(chrome.runtime.lastError.message));
			} else {
				resolve(id);
			}
		});
	});
}

async function stopRecording() {
	console.log("[Recorder] Stopping recording...");
	btnRecordText.textContent = "Stopping...";

	// Tell service worker to stop (it handles video via offscreen document)
	const result = await chrome.runtime.sendMessage({
		type: "STOP_RECORDING",
	});

	stopTimer();
	stopStatusPolling();

	if (result && result.success && result.session) {
		updateUI({ isRecording: false });

		// Open report page
		chrome.tabs.create({
			url: chrome.runtime.getURL(
				`pages/report.html?session=${result.session.id}&autodownload=true`,
			),
		});
	} else {
		console.error("[Recorder] Stop failed:", result?.error);
		updateUI({ isRecording: false });
	}
}

// ─── Init ──────────────────────────────────────────────────

init().catch(console.error);
