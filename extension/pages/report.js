// ─── Report Page Script ────────────────────────────────────

import {
	generateSteps,
	stepsToHtml,
	stepsToMarkdown,
	stepsToText,
} from "../shared/step-generator.js";
import { escapeHtml, formatDuration, getTimestamp } from "../shared/utils.js";

// ─── State ─────────────────────────────────────────────────

let currentSession = null;
let currentSteps = [];
let historyList = [];
let activeNetworkType = "All";

// ─── DOM Elements ──────────────────────────────────────────

const emptyState = document.getElementById("empty-state");
const reportView = document.getElementById("report-view");
const historyListEl = document.getElementById("history-list");
const reportTitle = document.getElementById("report-title");
const reportDate = document.getElementById("report-date");
const reportDuration = document.getElementById("report-duration");
const reportUrl = document.getElementById("report-url");
const stepsList = document.getElementById("steps-list");
const apiTableBody = document.getElementById("api-table-body");
const apiFilter = document.getElementById("api-filter");
const apiErrorsOnly = document.getElementById("api-errors-only");
const btnCopySteps = document.getElementById("btn-copy-steps");
const btnDelete = document.getElementById("btn-delete");
const btnDownloadVideo = document.getElementById("btn-download-video");
const btnExportHtml = document.getElementById("btn-export-html");
const btnExportMd = document.getElementById("btn-export-md");
const btnExportJson = document.getElementById("btn-export-json");
const btnExportZip = document.getElementById("btn-export-zip");
const toastContainer = document.getElementById("toast-container");
const videoSection = document.getElementById("video-section");
const videoTitle = document.getElementById("video-title");
const videoNoVideo = document.getElementById("video-no-video");
const networkTypeTabs = document.getElementById("network-type-tabs");
const btnRename = document.getElementById("btn-rename");

// ─── Initialization ────────────────────────────────────────

async function init() {
	console.log("[Report] Initializing...");

	try {
		await loadHistory();

		const params = new URLSearchParams(window.location.search);
		const sessionId = params.get("session");
		console.log("[Report] Session from URL:", sessionId);

		if (sessionId) {
			await loadSession(sessionId);
		}

		setupEventListeners();
		console.log("[Report] Initialized OK");
	} catch (err) {
		console.error("[Report] Init error:", err);
	}
}

function setupEventListeners() {
	// Copy steps
	btnCopySteps.addEventListener("click", copyStepsToClipboard);

	// Export buttons
	btnExportHtml.addEventListener("click", () => exportSingle("html"));
	btnExportMd.addEventListener("click", () => exportSingle("md"));
	btnExportJson.addEventListener("click", () => exportSingle("json"));
	btnExportZip.addEventListener("click", exportZip);

	// Delete
	btnDelete.addEventListener("click", deleteCurrentSession);

	// Rename (pencil button + click on title)
	btnRename.addEventListener("click", renameCurrentSession);
	const titleEl = document.getElementById("report-title");
	if (titleEl) {
		titleEl.style.cursor = "pointer";
		titleEl.addEventListener("click", renameCurrentSession);
	}

	// API filters
	apiFilter.addEventListener("input", renderApiTable);
	apiErrorsOnly.addEventListener("change", renderApiTable);

	// Network type tabs
	networkTypeTabs.addEventListener("click", (e) => {
		const tab = e.target.closest(".network-type-tab");
		if (!tab) return;
		networkTypeTabs
			.querySelectorAll(".network-type-tab")
			.forEach((t) => t.classList.remove("active"));
		tab.classList.add("active");
		activeNetworkType = tab.dataset.type;
		renderApiTable();
	});

	// Main tabs (Network / Steps / Export)
	setupMainTabs();

	// Column splitter drag
	setupSplitter();

	// Image thumbnail floating preview
	setupThumbPreview();
}

function setupMainTabs() {
	const tabBar = document.querySelector(".main-tabs");
	if (!tabBar) return;
	tabBar.addEventListener("click", (e) => {
		const tab = e.target.closest(".main-tab");
		if (!tab) return;
		const key = tab.dataset.tab;
		tabBar
			.querySelectorAll(".main-tab")
			.forEach((t) => t.classList.toggle("active", t === tab));
		document.querySelectorAll(".main-tab-panel").forEach((p) => {
			p.classList.toggle("active", p.dataset.tab === key);
		});
	});
}

function setupSplitter() {
	const splitter = document.getElementById("col-splitter");
	const left = document.querySelector(".col-left");
	const container = document.querySelector(".report-content");
	if (!splitter || !left || !container) return;

	// Restore persisted width
	const saved = localStorage.getItem("reportSplitLeft");
	if (saved) left.style.flex = `0 0 ${saved}px`;

	let dragging = false;
	splitter.addEventListener("mousedown", (e) => {
		dragging = true;
		splitter.classList.add("dragging");
		document.body.style.cursor = "col-resize";
		document.body.style.userSelect = "none";
		e.preventDefault();
	});
	window.addEventListener("mousemove", (e) => {
		if (!dragging) return;
		const rect = container.getBoundingClientRect();
		let w = e.clientX - rect.left - 24; // minus padding-left
		const min = 280;
		const max = rect.width - 320 - 6 - 48;
		if (w < min) w = min;
		if (w > max) w = max;
		left.style.flex = `0 0 ${w}px`;
	});
	window.addEventListener("mouseup", () => {
		if (!dragging) return;
		dragging = false;
		splitter.classList.remove("dragging");
		document.body.style.cursor = "";
		document.body.style.userSelect = "";
		const w = left.getBoundingClientRect().width;
		localStorage.setItem("reportSplitLeft", Math.round(w));
	});
}

// ─── History ───────────────────────────────────────────────

async function loadHistory() {
	console.log("[Report] Loading history...");

	let loaded = false;

	try {
		const result = await chrome.runtime.sendMessage({ type: "GET_HISTORY" });
		if (Array.isArray(result)) {
			historyList = result;
			loaded = true;
			console.log(
				"[Report] History loaded via SW:",
				historyList.length,
				"items",
			);
		}
	} catch (err) {
		console.warn("[Report] SW message failed:", err.message);
	}

	if (!loaded) {
		try {
			const data = await chrome.storage.local.get("recordings");
			historyList = data.recordings || [];
			loaded = true;
			console.log(
				"[Report] History loaded from storage:",
				historyList.length,
				"items",
			);
		} catch (err) {
			console.error("[Report] Storage read failed:", err);
			historyList = [];
		}
	}

	// Sync: import sessions from folder that aren't in chrome.storage
	await syncSessionsFromFolder();

	renderHistory();
}

/**
 * Scan the user-chosen folder for session-* dirs with session.json,
 * and import any sessions not already in chrome.storage history.
 */
async function syncSessionsFromFolder() {
	if (typeof FileStore === "undefined") return;

	try {
		const hasDir = await FileStore.hasDirectory();
		if (!hasDir) return;

		const folderSessions = await FileStore.scanAllSessions();
		if (folderSessions.length === 0) return;

		const existingIds = new Set(historyList.map((h) => h.id));
		const existingFolders = new Set();

		// Also check folderName in existing session data
		for (const item of historyList) {
			if (item.folderName) existingFolders.add(item.folderName);
			// Load full session to check folderName
			try {
				const data = await chrome.storage.local.get(`session_${item.id}`);
				const sess = data[`session_${item.id}`];
				if (sess?.folderName) existingFolders.add(sess.folderName);
			} catch {
				/* ignore */
			}
		}

		let imported = 0;
		for (const { folderName, session } of folderSessions) {
			// Skip if already known by ID or folder name
			const sessionId = session._meta?.sessionId || session.session?.id;
			if (sessionId && existingIds.has(sessionId)) continue;
			if (existingFolders.has(folderName)) continue;

			// Import this session
			const sessData = session.session || {};
			const id = sessionId || `imported-${Date.now()}-${imported}`;

			// Build full session object for chrome.storage
			const fullSession = {
				id,
				startTime:
					sessData.startTime ||
					new Date(
						folderName
							.replace("session-", "")
							.replace(/T/, "T")
							.replace(/-/g, (m, offset) => (offset > 10 ? ":" : m)),
					).getTime() ||
					Date.now(),
				endTime: sessData.endTime || null,
				duration: sessData.duration || 0,
				initialUrl: sessData.url || "",
				initialTitle: sessData.title || folderName,
				actions: [],
				apiRequests: session.apiRequests || [],
				hasVideo: true, // assume video exists in folder
				folderName,
				savedAt: Date.now(),
				_importedFromFolder: true,
			};

			// Check if video actually exists
			try {
				const videoData = await FileStore.loadVideo(folderName);
				fullSession.hasVideo = !!videoData;
			} catch {
				/* assume true */
			}

			// Save to chrome.storage
			await chrome.storage.local.set({ [`session_${id}`]: fullSession });

			// Add to history list
			const entry = {
				id,
				title: sessData.title || folderName,
				url: sessData.url || "",
				duration: sessData.duration || 0,
				durationFormatted: formatDurationMs(sessData.duration || 0),
				actionCount: 0,
				apiRequestCount: (session.apiRequests || []).length,
				hasVideo: fullSession.hasVideo,
				folderName,
				createdAt: sessData.startTime
					? new Date(sessData.startTime).toISOString()
					: new Date().toISOString(),
			};

			historyList.push(entry);
			existingIds.add(id);
			existingFolders.add(folderName);
			imported++;
		}

		if (imported > 0) {
			// Sort history newest first
			historyList.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

			// Persist updated history list
			await chrome.storage.local.set({ recordings: historyList });
			console.log(`[Report] Synced ${imported} session(s) from folder`);
			showToast(`Đã đồng bộ ${imported} recording từ thư mục`, "success");
		}
	} catch (err) {
		console.warn("[Report] Folder sync error:", err);
	}
}

function renderHistory() {
	if (historyList.length === 0) {
		historyListEl.innerHTML =
			'<div class="history-empty">No recordings yet</div>';
		return;
	}

	historyListEl.innerHTML = historyList
		.map(
			(item) => `
    <div class="history-item ${currentSession?.id === item.id ? "active" : ""}" data-id="${item.id}">
      <div class="history-item-title">${escapeHtml(item.title)}</div>
      <div class="history-item-meta">
        <span>${item.durationFormatted || "0:00"}</span>
        <span>${formatDate(item.createdAt)}</span>
      </div>
    </div>
  `,
		)
		.join("");

	historyListEl.querySelectorAll(".history-item").forEach((item) => {
		item.addEventListener("click", () => loadSession(item.dataset.id));
	});
}

function formatDate(isoString) {
	if (!isoString) return "-";
	const date = new Date(isoString);
	const now = new Date();
	const diff = now - date;

	if (diff < 86400000 && date.getDate() === now.getDate()) {
		return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
	}
	if (diff < 172800000) return "Yesterday";
	if (diff < 604800000) {
		return date.toLocaleDateString([], { weekday: "short" });
	}
	return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

// ─── Session Loading ───────────────────────────────────────

async function loadSession(sessionId) {
	console.log("[Report] Loading session:", sessionId);

	let session = null;

	try {
		session = await chrome.runtime.sendMessage({
			type: "GET_SESSION",
			sessionId,
		});
	} catch (err) {
		console.warn("[Report] SW session message failed:", err.message);
	}

	if (!session) {
		try {
			const data = await chrome.storage.local.get(`session_${sessionId}`);
			session = data[`session_${sessionId}`] || null;
		} catch (err) {
			console.error("[Report] Storage session read failed:", err);
		}
	}

	if (!session) {
		showToast("Session not found", "error");
		return;
	}

	console.log(
		"[Report] Session loaded:",
		session.id,
		"actions:",
		session.actions?.length,
		"api:",
		session.apiRequests?.length,
	);
	currentSession = session;
	currentSteps = generateSteps(session.actions || []);

	// Save autodownload flag BEFORE replaceState strips it from URL
	const autodownload = new URLSearchParams(window.location.search).get(
		"autodownload",
	);

	history.replaceState(null, "", `?session=${sessionId}`);

	renderSession();
	renderHistory();
	await loadVideo(sessionId);
	setupSaveHandler(sessionId);

	// Auto-save session to folder after fresh recording
	if (autodownload === "true") {
		// Check FileStore permission — may need user gesture after browser restart
		if (typeof FileStore !== "undefined") {
			const perm = await FileStore.checkPermission();
			if (perm === "granted") {
				await saveSessionToDownloads(sessionId);
			} else if (perm === "prompt") {
				// Need user gesture to re-grant permission
				showPermissionBanner(sessionId);
			} else {
				// No directory handle — show error
				showToast(
					"Chưa chọn thư mục lưu. Vào Settings → Re-run Setup.",
					"error",
				);
			}
		}
	}
}

/**
 * Show a banner asking user to click to re-grant folder access.
 * This happens after browser restart when FileStore permission resets to "prompt".
 */
function showPermissionBanner(sessionId) {
	const banner = document.createElement("div");
	banner.className = "permission-banner";
	banner.innerHTML = `
		<p>⚠️ Cần cấp lại quyền truy cập thư mục để lưu recording.</p>
		<button class="btn btn-primary" id="btn-grant-permission">📂 Cho phép & Lưu</button>
	`;
	// Insert at top of report view
	const reportView = document.getElementById("report-view");
	if (reportView) {
		reportView.insertBefore(banner, reportView.firstChild);
	}

	document
		.getElementById("btn-grant-permission")
		.addEventListener("click", async () => {
			const granted = await FileStore.requestPermission();
			if (granted) {
				banner.remove();
				await saveSessionToDownloads(sessionId);
			} else {
				showToast("Quyền bị từ chối. Vui lòng thử lại.", "error");
			}
		});
}

function setupThumbPreview() {
	let preview = document.getElementById("thumb-preview");
	if (!preview) {
		preview = document.createElement("div");
		preview.id = "thumb-preview";
		preview.className = "thumb-preview";
		preview.innerHTML = '<img alt="" referrerpolicy="no-referrer"/>';
		document.body.appendChild(preview);
	}
	const previewImg = preview.querySelector("img");
	let currentTarget = null;

	const positionPreview = (e) => {
		const pad = 16;
		const pw = preview.offsetWidth || 240;
		const ph = preview.offsetHeight || 240;
		let x = e.clientX + pad;
		let y = e.clientY + pad;
		if (x + pw > window.innerWidth - 8) x = e.clientX - pw - pad;
		if (y + ph > window.innerHeight - 8) y = e.clientY - ph - pad;
		if (y < 8) y = 8;
		preview.style.left = `${x}px`;
		preview.style.top = `${y}px`;
	};

	document.addEventListener("mouseover", (e) => {
		const thumb = e.target.closest(".api-thumb");
		if (!thumb) return;
		currentTarget = thumb;
		previewImg.src = thumb.src;
		positionPreview(e);
		preview.classList.add("visible");
	});

	document.addEventListener("mousemove", (e) => {
		if (!currentTarget) return;
		positionPreview(e);
	});

	document.addEventListener("mouseout", (e) => {
		const thumb = e.target.closest(".api-thumb");
		if (!thumb) return;
		if (thumb === currentTarget) {
			currentTarget = null;
			preview.classList.remove("visible");
		}
	});

	// Hide on scroll
	document.addEventListener(
		"scroll",
		() => {
			if (currentTarget) {
				currentTarget = null;
				preview.classList.remove("visible");
			}
		},
		true,
	);
}

async function loadVideo(sessionId) {
	const hasVideoFlag = currentSession?.hasVideo;

	if (!hasVideoFlag) {
		videoSection.classList.add("hidden");
		videoNoVideo.classList.remove("hidden");
		btnDownloadVideo.disabled = true;
		return;
	}

	try {
		let videoBlob = null;
		let mimeType = "video/webm";

		// 1. Try loading from folder (FileStore) if session has folderName
		if (currentSession.folderName && typeof FileStore !== "undefined") {
			const fileData = await FileStore.loadVideo(currentSession.folderName);
			if (fileData) {
				videoBlob = fileData.blob;
				mimeType = fileData.mimeType;
				console.log(
					"[Report] Video loaded from folder:",
					currentSession.folderName,
				);
			}
		}

		// 2. Fall back to IndexedDB (temp storage from recording)
		if (!videoBlob && typeof VideoStore !== "undefined") {
			const record = await window.VideoStore.getVideo(sessionId);
			if (record?.blob) {
				videoBlob = record.blob;
				mimeType = record.mimeType || "video/webm";
				console.log("[Report] Video loaded from IndexedDB, size:", record.size);
			}
		}

		if (!videoBlob) {
			console.log("[Report] No video found for session:", sessionId);
			videoSection.classList.add("hidden");
			videoNoVideo.classList.remove("hidden");
			btnDownloadVideo.disabled = true;
			return;
		}

		const videoPlayer = document.getElementById("video-player");
		const blobUrl = URL.createObjectURL(videoBlob);
		videoPlayer.src = blobUrl;
		videoPlayer.type = mimeType;

		videoSection.classList.remove("hidden");
		videoNoVideo.classList.add("hidden");
	} catch (err) {
		console.error("[Report] loadVideo error:", err);
		videoSection.classList.add("hidden");
		videoNoVideo.classList.remove("hidden");
		btnDownloadVideo.disabled = true;
	}
}

// ─── Save Session to Downloads ─────────────────────────────

/**
 * Build session data and save to the user-chosen folder via FileStore.
 * No user gesture needed. Fully automatic.
 */
async function saveSessionToDownloads(sessionId) {
	try {
		const sessionJson = {
			session: {
				id: currentSession.id,
				startTime: currentSession.startTime,
				endTime: currentSession.endTime,
				duration: currentSession.duration,
				url: currentSession.initialUrl,
				title: currentSession.initialTitle,
			},
			steps: currentSteps,
			apiRequests: currentSession.apiRequests || [],
		};

		// Get video blob from IndexedDB (temp storage from offscreen recorder)
		let videoBlob = null;
		let videoDataUrl = null;
		if (currentSession?.hasVideo && typeof VideoStore !== "undefined") {
			const videoRecord = await VideoStore.getVideo(sessionId);
			if (videoRecord?.blob) {
				videoBlob = videoRecord.blob;
				videoDataUrl = "video.webm";
			}
		}

		// Generate standalone report HTML (video src points to local video.webm)
		const reportHtml = generateStandaloneHtml(sessionJson, videoDataUrl);

		// Save files to folder via FileStore → DownloadManager
		const result = await DownloadManager.saveSessionFiles({
			sessionId,
			videoBlob,
			reportHtml,
			sessionJson,
			timestamp: currentSession.startTime,
			onProgress: (completed, total, filename) => {
				console.log(`[Report] Saved ${completed}/${total}: ${filename}`);
			},
		});

		if (result.success) {
			// Store folderName in session metadata for future video loading
			try {
				const storageKey = `session_${sessionId}`;
				const data = await chrome.storage.local.get(storageKey);
				if (data[storageKey]) {
					data[storageKey].folderName = result.folderName;
					await chrome.storage.local.set({ [storageKey]: data[storageKey] });
				}
				// Update in-memory session too
				currentSession.folderName = result.folderName;
			} catch (e) {
				console.warn("[Report] Failed to store folderName:", e);
			}

			// Clean up video blob from IndexedDB — it's now on disk
			if (videoBlob && typeof VideoStore !== "undefined") {
				try {
					await VideoStore.deleteVideo(sessionId);
					console.log(
						"[Report] Video cleaned from IndexedDB after folder save",
					);
				} catch (e) {
					console.warn("[Report] Failed to clean video from IndexedDB:", e);
				}
			}

			const dirName = await FileStore.getDirectoryName();
			showToast(
				`Session saved to ${dirName || "folder"}/${result.folderName}`,
				"success",
			);
		} else {
			showToast(`Save failed: ${result.error || "unknown error"}`, "error");
		}

		return result;
	} catch (err) {
		console.error("[Report] saveSessionToDownloads error:", err);
		showToast("Save failed: " + err.message, "error");
		return { success: false, error: err.message };
	}
}

/** Convert a Blob to a data:URL string */
function blobToDataUrl(blob) {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(reader.result);
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(blob);
	});
}

function setupSaveHandler(sessionId) {
	btnDownloadVideo.disabled = false;
	btnDownloadVideo.onclick = () => saveSessionToDownloads(sessionId);
}

// ─── Render Session ────────────────────────────────────────

function renderSession() {
	if (!currentSession) {
		emptyState.classList.remove("hidden");
		reportView.classList.add("hidden");
		return;
	}

	emptyState.classList.add("hidden");
	reportView.classList.remove("hidden");

	// Header
	const title = currentSession.initialTitle || "Recording";
	reportTitle.textContent = title;
	reportDate.textContent = new Date(currentSession.startTime).toLocaleString();
	reportDuration.textContent = formatDurationMs(currentSession.duration);
	reportUrl.textContent = truncateUrl(currentSession.initialUrl);

	// Video title
	const dateStr = new Date(currentSession.startTime).toLocaleDateString([], {
		year: "numeric",
		month: "short",
		day: "numeric",
	});
	videoTitle.textContent = `${title} - ${dateStr}`;

	renderSteps();
	renderApiTable();
	renderEnvironment();
}

function renderEnvironment() {
	const root = document.getElementById("env-content");
	if (!root) return;
	const env = currentSession?.environment;
	if (!env) {
		root.innerHTML =
			'<div class="env-empty"><div class="env-empty-icon">📊</div><p>Không có dữ liệu môi trường</p><span>Recording cũ trước khi tính năng này được thêm.</span></div>';
		return;
	}

	const browserName = env.browser?.name || "Unknown";
	const browserVer = env.browser?.version || "";
	const osName = env.os?.name || "Unknown";
	const osVer = env.os?.version || "";

	const browserIcon = browserIconSvg(browserName);
	const osIcon = osIconSvg(osName);

	// Hero
	let html = `
		<div class="env-hero">
			<div class="env-hero-card">
				<div class="env-hero-icon">${browserIcon}</div>
				<div class="env-hero-text">
					<div class="env-hero-label">Browser</div>
					<div class="env-hero-title">${escapeHtml(browserName)}</div>
					<div class="env-hero-sub">${escapeHtml(browserVer || "—")}</div>
				</div>
			</div>
			<div class="env-hero-card">
				<div class="env-hero-icon">${osIcon}</div>
				<div class="env-hero-text">
					<div class="env-hero-label">Operating System</div>
					<div class="env-hero-title">${escapeHtml(osName)}</div>
					<div class="env-hero-sub">${escapeHtml(osVer || "—")}</div>
				</div>
			</div>
		</div>
	`;

	// Status pills row
	const onlinePill = env.online
		? `<span class="env-pill env-pill-ok">● Online</span>`
		: `<span class="env-pill env-pill-bad">● Offline</span>`;
	const cookiePill = env.cookieEnabled
		? `<span class="env-pill env-pill-ok">✓ Cookies</span>`
		: `<span class="env-pill env-pill-bad">✗ Cookies</span>`;
	const mobilePill = env.uaData?.mobile
		? `<span class="env-pill env-pill-info">📱 Mobile</span>`
		: `<span class="env-pill env-pill-info">🖥 Desktop</span>`;
	html += `<div class="env-pills">${mobilePill}${onlinePill}${cookiePill}</div>`;

	// 4 grouped cards
	const cards = [
		{
			title: "Display",
			icon: "🖥",
			rows: [
				[
					"Screen",
					env.screen ? `${env.screen.width} × ${env.screen.height}` : "—",
				],
				[
					"Pixel Ratio",
					env.screen?.pixelRatio
						? `${(+env.screen.pixelRatio).toFixed(2)}x`
						: "—",
				],
				[
					"Color Depth",
					env.screen?.colorDepth ? `${env.screen.colorDepth}-bit` : "—",
				],
				[
					"Viewport",
					env.viewport ? `${env.viewport.width} × ${env.viewport.height}` : "—",
				],
			],
		},
		{
			title: "Hardware",
			icon: "⚡",
			rows: [
				["Platform", env.platform || "—"],
				[
					"CPU Cores",
					env.hardwareConcurrency ? `${env.hardwareConcurrency}` : "—",
				],
				["Memory", env.deviceMemory ? `${env.deviceMemory} GB` : "—"],
				["Vendor", env.vendor || "—"],
			],
		},
		{
			title: "Network",
			icon: "📡",
			rows: env.connection
				? [
						["Type", env.connection.effectiveType || "—"],
						[
							"Downlink",
							env.connection.downlink ? `${env.connection.downlink} Mbps` : "—",
						],
						["RTT", env.connection.rtt ? `${env.connection.rtt} ms` : "—"],
						["Save Data", env.connection.saveData ? "On" : "Off"],
					]
				: [["Status", "Network Information API không khả dụng"]],
		},
		{
			title: "Locale",
			icon: "🌐",
			rows: [
				["Language", env.language || "—"],
				["Languages", (env.languages || []).join(", ") || "—"],
				["Timezone", env.timezone || "—"],
			],
		},
	];

	html += '<div class="env-cards-grid">';
	for (const card of cards) {
		html += `
			<div class="env-card">
				<div class="env-card-header">
					<span class="env-card-icon">${card.icon}</span>
					<span class="env-card-title">${escapeHtml(card.title)}</span>
				</div>
				<div class="env-card-body">
					${card.rows
						.map(
							([k, v]) => `
						<div class="env-card-row">
							<span class="env-card-key">${escapeHtml(k)}</span>
							<span class="env-card-val">${escapeHtml(String(v))}</span>
						</div>`,
						)
						.join("")}
				</div>
			</div>
		`;
	}
	html += "</div>";

	// Page card
	const pageUrl = env.page?.url || "";
	html += `
		<div class="env-card env-card-wide">
			<div class="env-card-header">
				<span class="env-card-icon">🔗</span>
				<span class="env-card-title">Page</span>
				${pageUrl ? `<a class="env-card-link" href="${escapeHtml(pageUrl)}" target="_blank" rel="noopener">Open ↗</a>` : ""}
			</div>
			<div class="env-card-body">
				<div class="env-card-row">
					<span class="env-card-key">URL</span>
					<span class="env-card-val env-card-val-mono">${escapeHtml(pageUrl || "—")}</span>
				</div>
				<div class="env-card-row">
					<span class="env-card-key">Title</span>
					<span class="env-card-val">${escapeHtml(env.page?.title || "—")}</span>
				</div>
				${
					env.page?.referrer
						? `<div class="env-card-row">
							<span class="env-card-key">Referrer</span>
							<span class="env-card-val env-card-val-mono">${escapeHtml(env.page.referrer)}</span>
						</div>`
						: ""
				}
			</div>
		</div>
	`;

	// User Agent (collapsible)
	html += `
		<details class="env-ua-details">
			<summary class="env-ua-summary">
				<span class="env-card-icon">🆔</span>
				<span class="env-card-title">User Agent</span>
				<button class="detail-copy-btn env-ua-copy" data-copy="${escapeHtml(env.userAgent)}" type="button">Copy</button>
			</summary>
			<pre class="env-ua-pre">${escapeHtml(env.userAgent)}</pre>
		</details>
	`;

	root.innerHTML = html;

	// Wire copy button (stop propagation to avoid toggling details)
	root.querySelectorAll(".detail-copy-btn").forEach((btn) => {
		btn.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			navigator.clipboard.writeText(btn.dataset.copy).then(() => {
				const old = btn.textContent;
				btn.textContent = "Copied!";
				setTimeout(() => (btn.textContent = old), 1500);
			});
		});
	});
}

function browserIconSvg(name) {
	const map = {
		Chrome: "🌐",
		Edge: "🌊",
		Firefox: "🦊",
		Safari: "🧭",
		Opera: "🔴",
	};
	return `<span class="env-emoji">${map[name] || "🌐"}</span>`;
}

function osIconSvg(name) {
	const map = {
		macOS: "",
		Windows: "🪟",
		Linux: "🐧",
		iOS: "📱",
		Android: "🤖",
	};
	return `<span class="env-emoji">${map[name] || "💻"}</span>`;
}

function renderSteps() {
	if (currentSteps.length === 0) {
		stepsList.innerHTML = '<div class="steps-empty">No actions recorded</div>';
		return;
	}

	stepsList.innerHTML = currentSteps
		.map((step) => {
			const tag = getStepTag(step.type);
			return `
    <div class="step-item">
      <div class="step-number">${step.number}</div>
      <div class="step-description"><span class="step-tag">[${escapeHtml(tag)}]</span> ${escapeHtml(step.description)}</div>
    </div>`;
		})
		.join("");
}

function getStepTag(type) {
	const tags = {
		click: "Click",
		typed: "Input",
		keypress: "Key",
		scroll: "Scroll",
		navigation: "Navigate",
		pageload: "Page",
		titlechange: "Title",
	};
	return tags[type] || "Action";
}

function renderApiTable() {
	const requests = currentSession?.apiRequests || [];
	const filterText = apiFilter.value.toLowerCase();
	const errorsOnly = apiErrorsOnly.checked;

	// Update tab counts
	updateTypeCounts(requests);

	const filtered = requests.filter((req) => {
		// Type tab filter
		if (activeNetworkType !== "All") {
			const type = req.type || "Other";
			if (type !== activeNetworkType) return false;
		}
		if (filterText) {
			const searchStr = `${req.url} ${req.method} ${req.type}`.toLowerCase();
			if (!searchStr.includes(filterText)) return false;
		}
		if (errorsOnly && req.status && req.status < 400) return false;
		return true;
	});

	if (filtered.length === 0) {
		apiTableBody.innerHTML =
			'<tr><td colspan="9" style="text-align:center;color:#9ca3af;padding:24px;">No API requests</td></tr>';
		return;
	}

	apiTableBody.innerHTML = filtered
		.map((req, index) => {
			const name = extractName(req.url);
			const domain = extractDomain(req.url);
			const hasDetail = !!req.detail;
			const isImg = (req.type || "") === "Img";
			const nameCell = isImg
				? `<div class="api-name-with-thumb">
						<img class="api-thumb" src="${escapeHtml(req.url)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display='none'"/>
						<span>${escapeHtml(name)}</span>
					</div>`
				: escapeHtml(name);
			const initiator = req.rawType || req.initiatorType || "—";
			const sizeStr =
				req.transferSize > 0
					? formatBytes(req.transferSize)
					: req.encodedBodySize > 0
						? formatBytes(req.encodedBodySize)
						: "—";
			const timeStr =
				req.duration != null && req.duration >= 0 ? `${req.duration} ms` : "—";
			return `
    <tr class="api-row ${hasDetail ? "has-detail" : ""}" data-index="${index}">
      <td>${index + 1}</td>
      <td class="api-name">${nameCell}</td>
      <td><span class="api-method">${req.method || "-"}</span></td>
      <td><span class="api-status ${getStatusClass(req.status)}">${req.status || req.error || "-"}</span></td>
      <td><span class="api-domain" title="${escapeHtml(req.url)}">${escapeHtml(domain)}</span></td>
      <td><span class="api-type">${req.type || "-"}</span></td>
      <td class="api-initiator">${escapeHtml(initiator)}</td>
      <td class="api-size">${sizeStr}</td>
      <td class="api-time">${timeStr}</td>
    </tr>`;
		})
		.join("");

	// Add click handlers for expanding details
	apiTableBody.querySelectorAll(".api-row").forEach((row) => {
		row.addEventListener("click", () => {
			const idx = parseInt(row.dataset.index, 10);
			toggleApiDetail(row, filtered[idx]);
		});
	});
}

function updateTypeCounts(requests) {
	const counts = { All: requests.length };
	const typeLabels = [
		"Fetch/XHR",
		"Doc",
		"CSS",
		"JS",
		"Font",
		"Img",
		"Media",
		"Manifest",
		"Socket",
		"Wasm",
		"Other",
	];

	for (const label of typeLabels) {
		counts[label] = requests.filter(
			(r) => (r.type || "Other") === label,
		).length;
	}

	networkTypeTabs.querySelectorAll(".network-type-tab").forEach((tab) => {
		const type = tab.dataset.type;
		const count = counts[type] || 0;
		const label = type;
		const countEl = tab.querySelector(".tab-count");
		if (type === "All") {
			if (countEl) countEl.remove();
		} else if (count > 0) {
			if (countEl) {
				countEl.textContent = count;
			} else {
				const span = document.createElement("span");
				span.className = "tab-count";
				span.textContent = count;
				tab.appendChild(span);
			}
			tab.classList.remove("tab-empty");
		} else {
			if (countEl) countEl.remove();
			tab.classList.add("tab-empty");
		}
	});
}

function toggleApiDetail(row, req) {
	// If already expanded, collapse
	const existing = row.nextElementSibling;
	if (existing && existing.classList.contains("api-detail-row")) {
		existing.remove();
		row.classList.remove("expanded");
		return;
	}

	// Close any other expanded detail
	apiTableBody.querySelectorAll(".api-detail-row").forEach((r) => r.remove());
	apiTableBody
		.querySelectorAll(".api-row.expanded")
		.forEach((r) => r.classList.remove("expanded"));

	row.classList.add("expanded");

	// Build detail content
	const detailRow = document.createElement("tr");
	detailRow.className = "api-detail-row";
	const detailCell = document.createElement("td");
	detailCell.colSpan = 9;
	detailCell.innerHTML = buildDetailPanel(req);
	detailRow.appendChild(detailCell);
	row.after(detailRow);

	// Setup tab switching
	detailCell.querySelectorAll(".detail-tab").forEach((tab) => {
		tab.addEventListener("click", () => {
			const target = tab.dataset.tab;
			detailCell
				.querySelectorAll(".detail-tab")
				.forEach((t) => t.classList.remove("active"));
			detailCell
				.querySelectorAll(".detail-tab-content")
				.forEach((c) => c.classList.remove("active"));
			tab.classList.add("active");
			detailCell
				.querySelector(`.detail-tab-content[data-tab="${target}"]`)
				?.classList.add("active");
		});
	});

	// Setup copy buttons
	detailCell.querySelectorAll(".detail-copy-btn").forEach((btn) => {
		btn.addEventListener("click", (e) => {
			e.stopPropagation();
			const content = btn.dataset.copy;
			navigator.clipboard.writeText(content).then(() => {
				btn.textContent = "Copied!";
				setTimeout(() => (btn.textContent = "Copy"), 1500);
			});
		});
	});
}

function buildDetailPanel(req) {
	const detail = req.detail || {};
	const hasReqHeaders =
		detail.requestHeaders && Object.keys(detail.requestHeaders).length > 0;
	const hasResHeaders =
		detail.responseHeaders && Object.keys(detail.responseHeaders).length > 0;
	const hasPayload = !!detail.requestBody;
	const hasResponse = !!detail.responseBody;

	let html = '<div class="api-detail-panel">';

	// Tabs - always show URL tab first
	const tabs = [{ id: "url", label: "URL", active: true }];
	if (hasReqHeaders)
		tabs.push({ id: "req-headers", label: "Request Headers", active: false });
	if (hasPayload) tabs.push({ id: "payload", label: "Payload", active: false });
	if (hasResHeaders)
		tabs.push({ id: "res-headers", label: "Response Header", active: false });
	if (hasResponse)
		tabs.push({ id: "response", label: "Response", active: false });

	html += '<div class="detail-tabs">';
	for (const tab of tabs) {
		html += `<button class="detail-tab${tab.active ? " active" : ""}" data-tab="${tab.id}">${tab.label}</button>`;
	}
	html += "</div>";

	// ── URL tab (always present) ──
	html += '<div class="detail-tab-content active" data-tab="url">';
	html += `<div class="detail-url">
		<span class="detail-url-method ${(req.method || "GET").toLowerCase()}">${req.method || "GET"}</span>
		<span class="detail-url-text" title="${escapeHtml(req.url)}">${escapeHtml(req.url)}</span>
	</div>`;
	html += `<div class="detail-general">
		<div class="detail-info-row"><span class="detail-label">Status:</span> <span class="api-status ${getStatusClass(req.status)}">${req.status || "-"} ${detail.statusText || ""}</span></div>
		<div class="detail-info-row"><span class="detail-label">Duration:</span> ${req.duration != null ? req.duration + "ms" : "-"}</div>
		${req.transferSize ? `<div class="detail-info-row"><span class="detail-label">Size:</span> ${formatBytes(req.transferSize)}</div>` : ""}
		${detail.responseType ? `<div class="detail-info-row"><span class="detail-label">Content-Type:</span> ${escapeHtml(detail.responseType)}</div>` : ""}
	</div>`;
	// cURL copy section
	const curlCmd = buildCurlCommand(req);
	html += `<div class="detail-curl-section">
		<div class="detail-curl-header">
			<span class="detail-label">cURL:</span>
			<button class="detail-copy-btn detail-curl-btn" data-copy="${escapeHtml(curlCmd)}">Copy as cURL</button>
		</div>
		<pre class="detail-curl-pre">${escapeHtml(curlCmd)}</pre>
	</div>`;
	html += "</div>";

	// ── Request Headers tab ──
	if (hasReqHeaders) {
		html += '<div class="detail-tab-content" data-tab="req-headers">';
		html += renderHeaders(detail.requestHeaders);
		html += "</div>";
	}

	// ── Payload tab ──
	if (hasPayload) {
		html += '<div class="detail-tab-content" data-tab="payload">';
		html += renderBody(detail.requestBody, "payload");
		html += "</div>";
	}

	// ── Response Header tab ──
	if (hasResHeaders) {
		html += '<div class="detail-tab-content" data-tab="res-headers">';
		html += renderHeaders(detail.responseHeaders);
		html += "</div>";
	}

	// ── Response tab ──
	if (hasResponse) {
		html += '<div class="detail-tab-content" data-tab="response">';
		html += renderBody(detail.responseBody, "response");
		html += "</div>";
	}

	html += "</div>";
	return html;
}

function renderHeaders(headers) {
	let html = '<div class="detail-headers">';
	for (const [key, value] of Object.entries(headers)) {
		html += `<div class="detail-header-row">
			<span class="detail-header-key">${escapeHtml(key)}:</span>
			<span class="detail-header-value">${escapeHtml(String(value))}</span>
		</div>`;
	}
	html += "</div>";
	return html;
}

function renderBody(body, type) {
	if (!body) return '<div class="detail-empty">No body</div>';

	let formatted = body;
	let isJson = false;

	// Try to parse & pretty-print JSON
	try {
		const parsed = JSON.parse(body);
		formatted = JSON.stringify(parsed, null, 2);
		isJson = true;
	} catch {
		// Not JSON, show as-is
	}

	const copyAttr = `data-copy="${escapeHtml(body)}"`;

	return `<div class="detail-body-wrapper">
		<div class="detail-body-toolbar">
			<span class="detail-body-type">${isJson ? "JSON" : "Text"}</span>
			<button class="detail-copy-btn" ${copyAttr}>Copy</button>
		</div>
		<pre class="detail-body-content ${isJson ? "json" : ""}">${escapeHtml(formatted)}</pre>
	</div>`;
}

function formatBytes(bytes) {
	if (bytes === 0) return "0 B";
	if (bytes < 1024) return bytes + " B";
	if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
	return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

function extractName(url) {
	if (!url) return "-";
	try {
		const parsed = new URL(url);
		const parts = parsed.pathname.split("/").filter(Boolean);
		return parts[parts.length - 1] || parsed.pathname;
	} catch {
		return url.split("/").pop() || url;
	}
}

function extractDomain(url) {
	if (!url) return "-";
	try {
		return new URL(url).hostname;
	} catch {
		return url;
	}
}

function getStatusClass(status) {
	if (!status) return "";
	if (status >= 200 && status < 300) return "success";
	if (status >= 300 && status < 400) return "redirect";
	if (status >= 400 && status < 500) return "client-error";
	if (status >= 500) return "server-error";
	return "";
}

// ─── cURL builder ──────────────────────────────────────────

function shellEscape(str) {
	if (str == null) return "''";
	const s = String(str);
	// Single-quote everything; escape single quotes by closing/escaping/reopening
	return `'${s.replace(/'/g, "'\\''")}'`;
}

function buildCurlCommand(req) {
	const detail = req.detail || {};
	const method = (req.method || "GET").toUpperCase();
	const url = req.url || "";
	const parts = ["curl"];

	if (method !== "GET") {
		parts.push("-X", method);
	}
	parts.push(shellEscape(url));

	// Headers
	const headers = detail.requestHeaders || {};
	for (const [key, value] of Object.entries(headers)) {
		// Skip pseudo-headers (HTTP/2 headers starting with ":")
		if (key.startsWith(":")) continue;
		parts.push("\\\n  -H", shellEscape(`${key}: ${value}`));
	}

	// Body
	if (detail.requestBody) {
		const body =
			typeof detail.requestBody === "string"
				? detail.requestBody
				: JSON.stringify(detail.requestBody);
		parts.push("\\\n  --data-raw", shellEscape(body));
	}

	return parts.join(" ");
}

// ─── Actions ───────────────────────────────────────────────

async function copyStepsToClipboard() {
	const text = stepsToText(currentSteps);
	await navigator.clipboard.writeText(text);
	showToast("Steps copied to clipboard", "success");
}

async function renameCurrentSession() {
	if (!currentSession) {
		console.warn("[Report] Rename: no currentSession");
		return;
	}

	const titleEl = document.getElementById("report-title");
	if (!titleEl) return;

	const oldTitle = currentSession.initialTitle || "Recording";

	// Inline edit: replace h1 with input temporarily
	if (titleEl.querySelector("input")) return; // already editing

	const input = document.createElement("input");
	input.type = "text";
	input.value = oldTitle;
	input.className = "report-title-input";
	input.style.cssText =
		"font-size: inherit; font-weight: inherit; color: inherit; background: transparent; border: 1px solid var(--color-border); border-radius: 4px; padding: 2px 8px; width: 100%; max-width: 500px; font-family: inherit;";

	const originalText = titleEl.textContent;
	titleEl.textContent = "";
	titleEl.appendChild(input);
	input.focus();
	input.select();

	let finished = false;
	const finish = async (commit) => {
		if (finished) return;
		finished = true;
		const newTitle = input.value.trim();
		titleEl.textContent = commit && newTitle ? newTitle : originalText;

		if (!commit || !newTitle || newTitle === oldTitle) {
			console.log("[Report] Rename cancelled or unchanged");
			return;
		}

		await applyRename(newTitle);
	};

	input.addEventListener("keydown", (e) => {
		if (e.key === "Enter") {
			e.preventDefault();
			finish(true);
		} else if (e.key === "Escape") {
			e.preventDefault();
			finish(false);
		}
	});
	input.addEventListener("blur", () => finish(true));
}

async function applyRename(trimmed) {
	const sessionId = currentSession.id;
	console.log("[Report] Rename starting:", {
		sessionId,
		oldTitle: currentSession.initialTitle,
		newTitle: trimmed,
		folderName: currentSession.folderName,
	});

	try {
		// 1. Update chrome.storage session data
		const storageKey = `session_${sessionId}`;
		const data = await chrome.storage.local.get(storageKey);
		if (data[storageKey]) {
			data[storageKey].initialTitle = trimmed;
			await chrome.storage.local.set({ [storageKey]: data[storageKey] });
			console.log("[Report] Storage session updated");
		}

		// 2. Update history list entry
		const { recordings = [] } = await chrome.storage.local.get("recordings");
		const entry = recordings.find((r) => r.id === sessionId);
		if (entry) {
			entry.title = trimmed;
			await chrome.storage.local.set({ recordings });
			console.log("[Report] Storage history updated");
		}

		// 3. Rename folder on disk if session has a folder
		if (currentSession.folderName && typeof FileStore !== "undefined") {
			const safeName = trimmed
				.replace(/[<>:"/\\|?*]/g, "")
				.replace(/\s+/g, "-")
				.substring(0, 80);
			const newFolderName = safeName || currentSession.folderName;

			console.log("[Report] Folder rename plan:", {
				from: currentSession.folderName,
				to: newFolderName,
			});

			if (newFolderName !== currentSession.folderName) {
				const result = await FileStore.renameSession(
					currentSession.folderName,
					newFolderName,
				);
				console.log("[Report] FileStore.renameSession result:", result);

				if (result.success) {
					const updated = await chrome.storage.local.get(storageKey);
					if (updated[storageKey]) {
						updated[storageKey].folderName = newFolderName;
						await chrome.storage.local.set({
							[storageKey]: updated[storageKey],
						});
					}
					if (entry) {
						entry.folderName = newFolderName;
						await chrome.storage.local.set({ recordings });
					}
					currentSession.folderName = newFolderName;
					showToast("Đã đổi tên thành công", "success");
				} else {
					showToast(
						"Đổi tên folder thất bại: " + (result.error || "unknown"),
						"error",
					);
				}
			} else {
				showToast("Đã đổi tên thành công", "success");
			}
		} else {
			console.log(
				"[Report] No folder to rename (folderName missing or FileStore undefined)",
			);
			showToast("Đã đổi tên (chỉ trong app, không có folder)", "success");
		}

		// 4. Update in-memory state & UI
		currentSession.initialTitle = trimmed;
		const historyItem = historyList.find((h) => h.id === sessionId);
		if (historyItem) historyItem.title = trimmed;

		renderSession();
		renderHistory();
	} catch (err) {
		console.error("[Report] Rename error:", err);
		showToast("Đổi tên thất bại: " + err.message, "error");
	}
}

async function exportSingle(format) {
	if (!currentSession) return;

	const timestamp = getTimestamp();
	const metadata = {
		date: new Date(currentSession.startTime).toLocaleString(),
		duration: formatDurationMs(currentSession.duration),
		url: currentSession.initialUrl,
	};

	try {
		let blob, filename;

		switch (format) {
			case "html": {
				const html = stepsToHtml(currentSteps, metadata);
				blob = new Blob([html], { type: "text/html" });
				filename = `postmortem-report-${timestamp}.html`;
				break;
			}
			case "md": {
				const md = stepsToMarkdown(currentSteps, metadata);
				blob = new Blob([md], { type: "text/markdown" });
				filename = `postmortem-report-${timestamp}.md`;
				break;
			}
			case "json": {
				const data = {
					session: {
						id: currentSession.id,
						startTime: currentSession.startTime,
						endTime: currentSession.endTime,
						duration: currentSession.duration,
						url: currentSession.initialUrl,
						title: currentSession.initialTitle,
					},
					steps: currentSteps,
					apiRequests: currentSession.apiRequests,
				};
				blob = new Blob([JSON.stringify(data, null, 2)], {
					type: "application/json",
				});
				filename = `postmortem-data-${timestamp}.json`;
				break;
			}
		}

		if (blob && filename) {
			const url = URL.createObjectURL(blob);
			chrome.downloads.download({ url, filename, saveAs: true });
			showToast("Export started", "success");
		}
	} catch (err) {
		console.error("Export failed:", err);
		showToast("Export failed", "error");
	}
}

async function deleteCurrentSession() {
	if (!currentSession) return;
	if (!confirm("Delete this recording? This cannot be undone.")) return;

	const sessionId = currentSession.id;

	try {
		if (currentSession.hasVideo && typeof VideoStore !== "undefined") {
			await window.VideoStore.deleteVideo(sessionId);
		}
	} catch (err) {
		console.warn("[Report] Failed to delete video from IDB:", err);
	}

	// Delete session folder from disk
	try {
		if (currentSession.folderName && typeof FileStore !== "undefined") {
			await FileStore.deleteSession(currentSession.folderName);
		}
	} catch (err) {
		console.warn("[Report] Failed to delete session folder:", err);
	}

	const videoPlayer = document.getElementById("video-player");
	if (videoPlayer?.src?.startsWith("blob:")) {
		URL.revokeObjectURL(videoPlayer.src);
		videoPlayer.src = "";
	}

	await chrome.runtime.sendMessage({
		type: "DELETE_SESSION",
		sessionId,
	});

	currentSession = null;
	currentSteps = [];

	await loadHistory();

	emptyState.classList.remove("hidden");
	reportView.classList.add("hidden");
	history.replaceState(null, "", window.location.pathname);

	showToast("Recording deleted", "success");
}

// ─── Utilities ─────────────────────────────────────────────

function formatDurationMs(ms) {
	if (!ms || ms < 0) return "0:00";
	const seconds = Math.floor(ms / 1000);
	const mins = Math.floor(seconds / 60);
	const secs = seconds % 60;
	return `${mins}:${secs.toString().padStart(2, "0")}`;
}

function truncateUrl(url) {
	if (!url) return "-";
	try {
		const parsed = new URL(url);
		const path = parsed.pathname + parsed.search;
		if (path.length > 40) {
			return parsed.hostname + path.substring(0, 40) + "...";
		}
		return parsed.hostname + path;
	} catch {
		return url.length > 50 ? url.substring(0, 50) + "..." : url;
	}
}

function showToast(message, type = "info") {
	const toast = document.createElement("div");
	toast.className = `toast ${type}`;
	toast.textContent = message;
	toastContainer.appendChild(toast);
	setTimeout(() => toast.remove(), 3000);
}

// ─── Export ZIP ─────────────────────────────────────────────

async function exportZip() {
	if (!currentSession) {
		showToast("No session loaded", "error");
		return;
	}

	const btn = btnExportZip;
	const origText = btn.querySelector(".export-item-left span");
	const origLabel = origText?.textContent;
	if (origText) origText.textContent = "Generating ZIP...";
	btn.disabled = true;

	try {
		const zip = new JSZip();
		const sessionId = currentSession.id;
		const ts = getTimestamp();
		const folderName = `recording_${ts}`;
		const folder = zip.folder(folderName);

		// 1. Add video.webm
		let hasVideo = false;
		try {
			let videoBlob = null;
			// Try folder first
			if (currentSession.folderName && typeof FileStore !== "undefined") {
				const fileData = await FileStore.loadVideo(currentSession.folderName);
				if (fileData?.blob) videoBlob = fileData.blob;
			}
			// Fall back to IndexedDB
			if (!videoBlob && typeof VideoStore !== "undefined") {
				const videoData = await VideoStore.getVideo(sessionId);
				if (videoData?.blob) videoBlob = videoData.blob;
			}
			if (videoBlob) {
				folder.file("video.webm", videoBlob);
				hasVideo = true;
			}
		} catch (err) {
			console.warn("[Export ZIP] No video found:", err);
		}

		// 2. Add session.json
		const sessionJson = {
			session: {
				id: currentSession.id,
				startTime: currentSession.startTime,
				endTime: currentSession.endTime,
				duration: currentSession.duration,
				url: currentSession.initialUrl,
				title: currentSession.initialTitle,
			},
			steps: currentSteps,
			apiRequests: currentSession.apiRequests || [],
		};
		folder.file("session.json", JSON.stringify(sessionJson, null, 2));

		// 3. Add standalone report.html (video referenced as video.webm in same zip)
		const htmlContent = generateStandaloneHtml(
			sessionJson,
			hasVideo ? "video.webm" : null,
		);
		folder.file("report.html", htmlContent);

		// 4. Generate and download
		const blob = await zip.generateAsync({
			type: "blob",
			compression: "DEFLATE",
			compressionOptions: { level: 6 },
		});

		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = `${folderName}.zip`;
		document.body.appendChild(a);
		a.click();
		document.body.removeChild(a);
		URL.revokeObjectURL(url);

		showToast("ZIP exported successfully", "success");
	} catch (err) {
		console.error("[Export ZIP] Error:", err);
		showToast("Failed to export ZIP: " + err.message, "error");
	} finally {
		if (origText) origText.textContent = origLabel || "Export as ZIP";
		btn.disabled = false;
	}
}

function generateStandaloneHtml(sessionData, videoDataUrl) {
	const session = sessionData.session;
	const steps = sessionData.steps || [];
	const apiRequests = sessionData.apiRequests || [];
	const hasVideo = !!videoDataUrl;

	const startDate = session.startTime
		? new Date(session.startTime).toLocaleString()
		: "-";
	const duration = formatDurationMs(session.duration);

	const stepsHtml = steps
		.map((s, i) => {
			const tag = s.type || "action";
			return `<div class="step"><span class="step-num">${i + 1}</span><span class="step-tag tag-${tag}">${tag}</span><span class="step-text">${esc(s.description || "")}</span></div>`;
		})
		.join("");

	const apiRowsHtml = apiRequests
		.map((r, i) => {
			const statusCls = getStatusClassStandalone(r.status);
			const name = extractNameStandalone(r.url);
			const domain = extractDomainStandalone(r.url);
			const hasDetail = r.detail ? "has-detail" : "";
			let detailHtml = "";
			if (r.detail) {
				const d = r.detail;
				detailHtml = `<tr class="detail-row" style="display:none"><td colspan="6"><div class="detail-panel">
					<div class="detail-url"><span class="method-badge method-${(r.method || "GET").toLowerCase()}">${esc(r.method || "GET")}</span> <span class="detail-url-text">${esc(r.url || "")}</span></div>
					<div class="detail-info"><span>Status: <strong>${r.status || "-"} ${esc(d.statusText || "")}</strong></span><span>Duration: ${r.duration ? r.duration + "ms" : "-"}</span></div>
					<div class="detail-sections">
						${d.requestHeaders ? `<details><summary>Request Headers</summary><div class="headers">${renderHeadersStandalone(d.requestHeaders)}</div></details>` : ""}
						${d.responseHeaders ? `<details><summary>Response Headers</summary><div class="headers">${renderHeadersStandalone(d.responseHeaders)}</div></details>` : ""}
						${d.requestBody ? `<details><summary>Request Body</summary><pre class="body-pre">${esc(tryPrettyJson(d.requestBody))}</pre></details>` : ""}
						${d.responseBody ? `<details><summary>Response Body</summary><pre class="body-pre">${esc(tryPrettyJson(d.responseBody))}</pre></details>` : ""}
					</div>
				</div></td></tr>`;
			}
			return `<tr class="api-row ${hasDetail}" data-idx="${i}"><td>${i + 1}</td><td title="${esc(r.url || "")}">${esc(name)}</td><td>${esc(r.method || "-")}</td><td class="${statusCls}">${r.status || "-"}</td><td>${esc(domain)}</td><td>${esc(r.type || "-")}</td></tr>${detailHtml}`;
		})
		.join("");

	return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Recording Report - ${esc(session.title || "Untitled")}</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#f9fafb;color:#111827;line-height:1.5;padding:24px;max-width:1200px;margin:0 auto}
h1{font-size:20px;font-weight:600;margin-bottom:4px}
.meta{color:#6b7280;font-size:13px;margin-bottom:20px;display:flex;gap:16px;flex-wrap:wrap}
.meta span{display:inline-flex;align-items:center;gap:4px}
.section{background:#fff;border-radius:12px;border:1px solid #e5e7eb;margin-bottom:20px;overflow:hidden}
.section-title{font-size:15px;font-weight:600;padding:14px 18px;border-bottom:1px solid #e5e7eb;background:#f9fafb}
video{width:100%;display:block}
.no-video{padding:40px;text-align:center;color:#9ca3af}
.step{display:flex;align-items:center;gap:10px;padding:10px 18px;border-bottom:1px solid #f3f4f6;font-size:13px}
.step:last-child{border-bottom:none}
.step-num{width:24px;height:24px;border-radius:50%;background:#eef2ff;color:#4f46e5;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:600;flex-shrink:0}
.step-tag{font-size:11px;font-weight:500;padding:2px 8px;border-radius:4px;background:#f3f4f6;color:#6b7280;flex-shrink:0}
.tag-click{background:#dbeafe;color:#1d4ed8}.tag-typed,.tag-input{background:#fef3c7;color:#92400e}.tag-keypress,.tag-key{background:#fce7f3;color:#9d174d}.tag-navigation,.tag-navigate{background:#d1fae5;color:#065f46}.tag-scroll{background:#e0e7ff;color:#3730a3}.tag-pageload,.tag-page{background:#f3e8ff;color:#6b21a8}
table{width:100%;border-collapse:collapse;font-size:13px}
th{text-align:left;padding:10px 12px;background:#f9fafb;border-bottom:1px solid #e5e7eb;font-weight:500;color:#6b7280;font-size:12px}
.api-row td{padding:8px 12px;border-bottom:1px solid #f3f4f6}
.api-row.has-detail{cursor:pointer}.api-row.has-detail:hover{background:#f9fafb}
.success{color:#10b981}.client-error{color:#ef4444}.server-error{color:#ef4444}.redirect{color:#f59e0b}
.detail-panel{padding:16px;background:#fafafa;border:1px solid #e5e7eb;border-radius:8px;margin:8px 0}
.detail-url{font-size:12px;word-break:break-all;margin-bottom:10px;display:flex;align-items:flex-start;gap:8px}
.detail-url-text{color:#6b7280}
.method-badge{padding:2px 8px;border-radius:4px;font-weight:600;font-size:11px;color:#fff;flex-shrink:0}
.method-get{background:#10b981}.method-post{background:#3b82f6}.method-put{background:#f59e0b}.method-patch{background:#8b5cf6}.method-delete{background:#ef4444}.method-options,.method-head{background:#6b7280}
.detail-info{display:flex;gap:16px;font-size:12px;color:#6b7280;margin-bottom:12px}
details{margin-bottom:8px}
summary{cursor:pointer;font-size:12px;font-weight:500;padding:6px 0;color:#4f46e5}
.headers{font-size:12px}
.h-row{display:flex;padding:4px 0;border-bottom:1px solid #f3f4f6}
.h-key{font-weight:500;color:#4f46e5;min-width:180px;flex-shrink:0}
.h-val{color:#374151;word-break:break-all}
.body-pre{background:#1e1e2e;color:#cdd6f4;padding:12px;border-radius:8px;font-size:12px;overflow-x:auto;white-space:pre-wrap;word-break:break-all;max-height:400px;overflow-y:auto}
.empty{padding:40px;text-align:center;color:#9ca3af;font-size:13px}
@media(max-width:768px){body{padding:12px}.meta{flex-direction:column;gap:4px}}
</style>
</head>
<body>
<h1>${esc(session.title || "Recording Report")}</h1>
<div class="meta">
	<span>Date: ${esc(startDate)}</span>
	<span>Duration: ${esc(duration)}</span>
	<span>URL: ${esc(session.url || "-")}</span>
</div>

<div class="section">
	<div class="section-title">Video</div>
	${hasVideo ? `<video controls src="${videoDataUrl}" style="max-width:100%;border-radius:8px"></video>` : '<div class="no-video">No video recorded</div>'}
</div>

<div class="section">
	<div class="section-title">Steps (${steps.length})</div>
	${steps.length > 0 ? stepsHtml : '<div class="empty">No steps recorded</div>'}
</div>

<div class="section">
	<div class="section-title">Network (${apiRequests.length})</div>
	${
		apiRequests.length > 0
			? `<table><thead><tr><th>#</th><th>Name</th><th>Method</th><th>Status</th><th>Domain</th><th>Type</th></tr></thead><tbody>${apiRowsHtml}</tbody></table>`
			: '<div class="empty">No network requests recorded</div>'
	}
</div>

<script>
document.querySelectorAll('.api-row.has-detail').forEach(function(row){
	row.addEventListener('click',function(){
		var next=row.nextElementSibling;
		if(next&&next.classList.contains('detail-row')){
			next.style.display=next.style.display==='none'?'table-row':'none';
		}
	});
});
</script>
</body>
</html>`;
}

function esc(str) {
	if (!str) return "";
	return String(str)
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

function tryPrettyJson(str) {
	if (!str) return "";
	try {
		return JSON.stringify(JSON.parse(str), null, 2);
	} catch {
		return str;
	}
}

function getStatusClassStandalone(status) {
	if (!status) return "";
	if (status >= 200 && status < 300) return "success";
	if (status >= 300 && status < 400) return "redirect";
	if (status >= 400 && status < 500) return "client-error";
	if (status >= 500) return "server-error";
	return "";
}

function extractNameStandalone(url) {
	if (!url) return "-";
	try {
		const parsed = new URL(url);
		const parts = parsed.pathname.split("/").filter(Boolean);
		return parts[parts.length - 1] || parsed.hostname;
	} catch {
		return url.length > 30 ? url.substring(0, 30) + "..." : url;
	}
}

function extractDomainStandalone(url) {
	if (!url) return "-";
	try {
		return new URL(url).hostname;
	} catch {
		return "-";
	}
}

function renderHeadersStandalone(headers) {
	if (!headers || typeof headers !== "object") return "";
	return Object.entries(headers)
		.map(
			([k, v]) =>
				`<div class="h-row"><span class="h-key">${esc(k)}</span><span class="h-val">${esc(String(v))}</span></div>`,
		)
		.join("");
}

// ─── Init ──────────────────────────────────────────────────

init().catch((err) => console.error("[Report] Fatal init error:", err));
