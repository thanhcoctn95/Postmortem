// ─── Content Script ───────────────────────────────────────
// Captures DOM events (click, input, focus, scroll, submit, navigation)
// and sends them to service worker

// ─── Network Monitoring (runs independently, even after extension reload) ─
(() => {
	if (window.__postmortemNetworkActive) return;
	window.__postmortemNetworkActive = true;

	const networkBuffer = [];
	const methodCache = new Map();
	const detailCache = new Map(); // url -> detail (request/response headers, body)
	const MAX_BUFFER = 10000;
	const MAX_DETAIL_CACHE = 5000;
	let perfObserver = null;

	// Resolve relative URLs to absolute for matching with PerformanceObserver
	function resolveUrl(url) {
		if (!url) return "";
		try {
			return new URL(url, location.href).href;
		} catch (e) {
			return url;
		}
	}

	// Listen for method info + detail from main world (fetch/XHR interception)
	window.addEventListener("message", (event) => {
		if (event.source !== window) return;
		if (!event.data || !event.data._ic) return;

		if (event.data._ic === "method") {
			const url = resolveUrl(event.data.url);
			methodCache.set(url, event.data.method);
		} else if (event.data._ic === "detail") {
			const d = event.data;
			const resolvedUrl = resolveUrl(d.url);
			const key = resolvedUrl + "|" + d.method;
			detailCache.set(key, {
				requestHeaders: d.requestHeaders || {},
				requestBody: d.requestBody || null,
				responseHeaders: d.responseHeaders || {},
				responseBody: d.responseBody || null,
				responseType: d.responseType || "",
				status: d.status,
				statusText: d.statusText,
				timestamp: d.timestamp,
			});

			// Also try to attach detail to existing buffer entry
			for (let i = networkBuffer.length - 1; i >= 0; i--) {
				const entry = networkBuffer[i];
				if (
					entry.url === resolvedUrl &&
					!entry.detail &&
					Math.abs((entry.timestamp || 0) - (d.timestamp || 0)) < 5000
				) {
					entry.detail = detailCache.get(key);
					break;
				}
			}

			// Evict old entries if cache is too large
			if (detailCache.size > MAX_DETAIL_CACHE) {
				const keysIter = detailCache.keys();
				for (let i = 0; i < 1000; i++) {
					detailCache.delete(keysIter.next().value);
				}
			}
		}
	});

	// Note: network-interceptor.js runs in MAIN world via manifest
	// to capture fetch/XHR methods without CSP issues

	function mapInitiatorType(type) {
		const map = {
			fetch: "Fetch/XHR",
			xmlhttprequest: "Fetch/XHR",
			script: "JS",
			img: "Img",
			css: "CSS",
			link: "CSS",
			font: "Font",
			video: "Media",
			audio: "Media",
			beacon: "Fetch/XHR",
			iframe: "Doc",
			navigation: "Doc",
			other: "Other",
		};
		return map[type] || "Other";
	}

	function processNetworkEntry(entry) {
		if (
			entry.name.startsWith("chrome-extension://") ||
			entry.name.startsWith("chrome://") ||
			entry.name.startsWith("moz-extension://") ||
			entry.name.startsWith("data:") ||
			entry.name.startsWith("about:") ||
			entry.name.startsWith("blob:")
		) {
			return;
		}

		let name = "";
		let domain = "";
		try {
			const url = new URL(entry.name);
			const parts = url.pathname.split("/").filter(Boolean);
			name = parts[parts.length - 1] || url.pathname || url.hostname;
			if (url.search && name && !name.includes("?")) {
				name = name + url.search.substring(0, 30);
			}
			domain = url.hostname;
		} catch (e) {
			name = entry.name.substring(0, 60);
		}

		const isFetchXhr =
			entry.initiatorType === "fetch" ||
			entry.initiatorType === "xmlhttprequest";
		const method = methodCache.get(entry.name) || (isFetchXhr ? "" : "GET");
		if (method && methodCache.has(entry.name)) {
			methodCache.delete(entry.name);
		}

		const networkEntry = {
			url: entry.name,
			name: name,
			domain: domain,
			method: method,
			status: entry.responseStatus || 0,
			type: mapInitiatorType(entry.initiatorType),
			rawType: entry.initiatorType,
			duration: Math.round(entry.duration),
			transferSize: entry.transferSize || 0,
			encodedBodySize: entry.encodedBodySize || 0,
			timestamp: Math.round(performance.timeOrigin + entry.startTime),
		};

		// Attach detail from interceptor cache if available
		const detailKey = entry.name + "|" + method;
		if (detailCache.has(detailKey)) {
			networkEntry.detail = detailCache.get(detailKey);
			detailCache.delete(detailKey);
		} else if (isFetchXhr) {
			// Try matching just by URL (method might be empty)
			for (const [key, detail] of detailCache) {
				if (
					key.startsWith(entry.name + "|") &&
					Math.abs((detail.timestamp || 0) - networkEntry.timestamp) < 5000
				) {
					networkEntry.detail = detail;
					detailCache.delete(key);
					break;
				}
			}
		}

		if (networkBuffer.length < MAX_BUFFER) {
			networkBuffer.push(networkEntry);
		}
	}

	// Collect entries from Performance API directly (fallback)
	function collectFromPerformanceAPI() {
		try {
			const entries = performance.getEntriesByType("resource");
			const existingUrls = new Set(
				networkBuffer.map((e) => e.url + "|" + e.timestamp),
			);
			for (const entry of entries) {
				const ts = Math.round(performance.timeOrigin + entry.startTime);
				const key = entry.name + "|" + ts;
				if (!existingUrls.has(key)) {
					processNetworkEntry(entry);
				}
			}
		} catch (e) {
			console.debug("[Postmortem] Performance API fallback failed:", e.message);
		}
	}

	// Start PerformanceObserver to capture all resource loads
	try {
		perfObserver = new PerformanceObserver((list) => {
			for (const entry of list.getEntries()) {
				processNetworkEntry(entry);
			}
		});
		perfObserver.observe({ type: "resource", buffered: true });
		console.debug(
			"[Postmortem] PerformanceObserver started, initial buffer:",
			networkBuffer.length,
		);
	} catch (e) {
		console.warn(
			"[Postmortem] PerformanceObserver not available, using fallback:",
			e,
		);
		// Fallback: poll performance API periodically
		setInterval(collectFromPerformanceAPI, 2000);
	}

	// Inject interceptor early
	// Network interceptor loaded via manifest (MAIN world)

	// Message handler for SW → Content communication
	chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
		if (message.type === "GET_NETWORK_DATA") {
			// If observer missed entries, collect from Performance API directly
			if (networkBuffer.length === 0) {
				collectFromPerformanceAPI();
			}
			console.debug(
				"[Postmortem] GET_NETWORK_DATA: sending",
				networkBuffer.length,
				"entries",
			);
			sendResponse({ entries: networkBuffer.slice() });
			return true;
		}
		if (message.type === "CLEAR_NETWORK_DATA") {
			networkBuffer.length = 0;
			methodCache.clear();
			detailCache.clear();
			sendResponse({ success: true });
			return true;
		}
		if (message.type === "GET_ENVIRONMENT") {
			try {
				sendResponse({ environment: collectEnvironment() });
			} catch (e) {
				sendResponse({ environment: null, error: e.message });
			}
			return true;
		}
	});

	function collectEnvironment() {
		const ua = navigator.userAgent;
		const uaData = navigator.userAgentData || null;
		const screen = window.screen || {};
		const conn =
			navigator.connection ||
			navigator.mozConnection ||
			navigator.webkitConnection ||
			null;

		return {
			userAgent: ua,
			browser: parseBrowser(ua),
			os: parseOS(ua),
			platform: navigator.platform || "",
			vendor: navigator.vendor || "",
			language: navigator.language || "",
			languages: Array.isArray(navigator.languages)
				? navigator.languages.slice(0, 5)
				: [],
			timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "",
			cookieEnabled: navigator.cookieEnabled,
			online: navigator.onLine,
			deviceMemory: navigator.deviceMemory || null,
			hardwareConcurrency: navigator.hardwareConcurrency || null,
			screen: {
				width: screen.width || 0,
				height: screen.height || 0,
				availWidth: screen.availWidth || 0,
				availHeight: screen.availHeight || 0,
				colorDepth: screen.colorDepth || 0,
				pixelRatio: window.devicePixelRatio || 1,
			},
			viewport: {
				width: window.innerWidth || 0,
				height: window.innerHeight || 0,
			},
			connection: conn
				? {
						effectiveType: conn.effectiveType || null,
						downlink: conn.downlink || null,
						rtt: conn.rtt || null,
						saveData: conn.saveData || false,
					}
				: null,
			uaData: uaData
				? {
						mobile: uaData.mobile,
						platform: uaData.platform,
						brands: uaData.brands || [],
					}
				: null,
			page: {
				url: location.href,
				title: document.title,
				referrer: document.referrer || "",
			},
			capturedAt: Date.now(),
		};
	}

	function parseBrowser(ua) {
		const tests = [
			{ name: "Edge", re: /Edg\/(\S+)/ },
			{ name: "Opera", re: /OPR\/(\S+)/ },
			{ name: "Chrome", re: /Chrome\/(\S+)/ },
			{ name: "Firefox", re: /Firefox\/(\S+)/ },
			{ name: "Safari", re: /Version\/(\S+).*Safari/ },
		];
		for (const t of tests) {
			const m = ua.match(t.re);
			if (m) return { name: t.name, version: m[1] };
		}
		return { name: "Unknown", version: "" };
	}

	function parseOS(ua) {
		if (/Windows NT 10/.test(ua)) return { name: "Windows", version: "10/11" };
		if (/Windows NT 6\.3/.test(ua)) return { name: "Windows", version: "8.1" };
		if (/Windows NT 6\.2/.test(ua)) return { name: "Windows", version: "8" };
		if (/Windows NT 6\.1/.test(ua)) return { name: "Windows", version: "7" };
		if (/Windows/.test(ua)) return { name: "Windows", version: "" };
		const macM = ua.match(/Mac OS X ([\d_]+)/);
		if (macM) return { name: "macOS", version: macM[1].replace(/_/g, ".") };
		const iosM = ua.match(/OS ([\d_]+) like Mac OS X/);
		if (iosM) return { name: "iOS", version: iosM[1].replace(/_/g, ".") };
		const androidM = ua.match(/Android (\d+(?:\.\d+)*)/);
		if (androidM) return { name: "Android", version: androidM[1] };
		if (/Linux/.test(ua)) return { name: "Linux", version: "" };
		return { name: "Unknown", version: "" };
	}

	console.debug("[Postmortem] Network monitoring initialized");
})();

// ─── DOM Event Capture ─────────────────────────────────────
(() => {
	// Prevent duplicate injection
	if (window.__postmortemInjected) return;
	window.__postmortemInjected = true;

	// ─── Element Info Extraction ─────────────────────────────

	function getElementInfo(el) {
		if (!el || el.nodeType !== 1) return null;

		const tag = el.tagName.toLowerCase();
		const info = {
			tag,
			id: el.id || null,
			classes:
				el.className && typeof el.className === "string"
					? el.className.split(/\s+/).filter(Boolean)
					: [],
			type: el.type || null,
			name: el.name || null,
			role: el.getAttribute("role") || null,
			ariaLabel: el.getAttribute("aria-label") || null,
			placeholder: el.placeholder || null,
			href: tag === "a" ? el.href : null,
			text: getElementText(el),
			value: getElementValue(el),
			selector: buildSelector(el),
			label: getHumanLabel(el),
			context: getElementContext(el),
			pageUrl: window.location.href,
			pageTitle: document.title,
		};

		return info;
	}

	function getElementText(el) {
		const tag = el.tagName.toLowerCase();
		let text = "";

		if (tag === "input" || tag === "textarea" || tag === "select") {
			return null;
		}

		// Get direct text content, not nested
		for (const child of el.childNodes) {
			if (child.nodeType === 3) {
				// Text node
				text += child.textContent;
			}
		}

		text = text.trim();
		if (!text && el.textContent) {
			text = el.textContent.trim();
		}

		// Truncate long text
		return text.length > 100 ? text.substring(0, 100) + "..." : text;
	}

	function getElementValue(el) {
		const tag = el.tagName.toLowerCase();
		if (tag === "input" || tag === "textarea") {
			const val = el.value || "";
			return val.length > 100 ? val.substring(0, 100) + "..." : val;
		}
		if (tag === "select") {
			const selected = el.options[el.selectedIndex];
			return selected ? selected.text : null;
		}
		return null;
	}

	function buildSelector(el) {
		const parts = [];

		// ID is most specific
		if (el.id) {
			return `#${el.id}`;
		}

		// Tag name
		const tag = el.tagName.toLowerCase();
		parts.push(tag);

		// Add type for inputs
		if (el.type && (tag === "input" || tag === "button")) {
			parts.push(`[type="${el.type}"]`);
		}

		// Add name attribute
		if (el.name) {
			parts.push(`[name="${el.name}"]`);
		}

		// Add first meaningful class
		if (el.className && typeof el.className === "string") {
			const classes = el.className
				.split(/\s+/)
				.filter((c) => c && !c.match(/^(js-|is-|has-)/));
			if (classes.length > 0) {
				parts.push(`.${classes[0]}`);
			}
		}

		return parts.join("");
	}

	function getHumanLabel(el) {
		const tag = el.tagName.toLowerCase();

		// SVG elements - get parent's label or nearby text
		if (tag === "svg" || el.closest("svg")) {
			const svgEl = tag === "svg" ? el : el.closest("svg");
			// Check parent for aria-label
			const parent = svgEl.parentElement;
			if (parent) {
				const parentLabel = parent.getAttribute("aria-label");
				if (parentLabel) return parentLabel;
				// If parent is button/link, get its label
				const parentTag = parent.tagName.toLowerCase();
				if (parentTag === "button" || parentTag === "a") {
					const text = parent.textContent.trim();
					if (text && text.length < 50) return text;
					return parent.title || null;
				}
			}
			// Return icon indicator
			return "[icon]";
		}

		// Check aria-label first
		const ariaLabel = el.getAttribute("aria-label");
		if (ariaLabel) return ariaLabel;

		// Check title
		if (el.title) return el.title;

		// For links and buttons, use text content
		if (tag === "a" || tag === "button") {
			const text = el.textContent.trim();
			if (text && text.length < 50) return text;
		}

		// For inputs, check associated label
		if (tag === "input" || tag === "textarea" || tag === "select") {
			// Check for label with 'for' attribute
			if (el.id) {
				const label = document.querySelector(`label[for="${el.id}"]`);
				if (label) return label.textContent.trim();
			}
			// Check for wrapping label
			const parentLabel = el.closest("label");
			if (parentLabel) {
				const text = parentLabel.textContent.replace(el.value || "", "").trim();
				if (text) return text;
			}
			// Use placeholder
			if (el.placeholder) return el.placeholder;
			// Use name
			if (el.name) return el.name.replace(/[-_]/g, " ");
		}

		// For images, use alt
		if (tag === "img" && el.alt) return el.alt;

		// For div/span/other - get innerText (visible text only)
		if (
			[
				"div",
				"span",
				"p",
				"li",
				"td",
				"th",
				"h1",
				"h2",
				"h3",
				"h4",
				"h5",
				"h6",
			].includes(tag)
		) {
			// Try innerText first (visible text only, respects CSS display)
			const innerText = el.innerText?.trim();
			if (innerText && innerText.length > 0 && innerText.length < 100) {
				// Clean up - take first line if multiline
				const firstLine = innerText.split("\n")[0].trim();
				if (firstLine.length > 0 && firstLine.length < 80) {
					return firstLine;
				}
			}
		}

		// Fallback to text content
		const text = el.textContent?.trim();
		if (text && text.length < 50) return text;

		return null;
	}

	function getElementContext(el) {
		const contextTags = [
			"form",
			"nav",
			"header",
			"footer",
			"dialog",
			"main",
			"aside",
			"section",
			"article",
		];
		const contextRoles = [
			"navigation",
			"menu",
			"menubar",
			"toolbar",
			"dialog",
			"form",
		];

		let current = el.parentElement;
		let depth = 0;
		const maxDepth = 5;

		while (current && depth < maxDepth) {
			const tag = current.tagName.toLowerCase();
			const role = current.getAttribute("role");

			if (contextTags.includes(tag)) {
				const label = current.getAttribute("aria-label") || current.id || tag;
				return label;
			}

			if (role && contextRoles.includes(role)) {
				const label = current.getAttribute("aria-label") || current.id || role;
				return label;
			}

			current = current.parentElement;
			depth++;
		}

		return null;
	}

	// ─── Event Sending ───────────────────────────────────────

	function sendEvent(data) {
		try {
			chrome.runtime.sendMessage({
				type: "DOM_EVENT",
				data: {
					...data,
					timestamp: Date.now(),
					frameUrl: window.location.href,
					isMainFrame: window === window.top,
				},
			});
		} catch (e) {
			// Extension context may be invalidated
			console.debug("[Postmortem] Failed to send event:", e.message);
		}
	}

	// ─── Event Listeners ─────────────────────────────────────

	// Track focused element for typed events
	let lastFocusedElement = null;

	// Click events
	document.addEventListener(
		"click",
		(e) => {
			const el = e.target;
			sendEvent({
				eventType: "click",
				x: e.screenX,
				y: e.screenY,
				clientX: e.clientX,
				clientY: e.clientY,
				button: e.button,
				element: getElementInfo(el),
			});
		},
		true,
	);

	// Input events (debounced per element)
	const inputDebounce = new Map();
	document.addEventListener(
		"input",
		(e) => {
			const el = e.target;
			const key = el.id || el.name || "input";

			// Debounce: only send after 300ms of no input
			clearTimeout(inputDebounce.get(key));
			inputDebounce.set(
				key,
				setTimeout(() => {
					sendEvent({
						eventType: "input",
						value: el.value
							? el.value.length > 100
								? el.value.substring(0, 100) + "..."
								: el.value
							: "",
						element: getElementInfo(el),
					});
					inputDebounce.delete(key);
				}, 300),
			);
		},
		true,
	);

	// Focus events
	document.addEventListener(
		"focusin",
		(e) => {
			const el = e.target;
			if (el.tagName && ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) {
				lastFocusedElement = getElementInfo(el);
				sendEvent({
					eventType: "focus",
					element: lastFocusedElement,
				});
			}
		},
		true,
	);

	// Submit events
	document.addEventListener(
		"submit",
		(e) => {
			const form = e.target;
			sendEvent({
				eventType: "submit",
				element: getElementInfo(form),
			});
		},
		true,
	);

	// Scroll events (throttled)
	let lastScrollTime = 0;
	let lastScrollY = window.scrollY;
	window.addEventListener(
		"scroll",
		() => {
			const now = Date.now();
			if (now - lastScrollTime < 500) return; // Throttle to 500ms
			lastScrollTime = now;

			const direction = window.scrollY > lastScrollY ? "down" : "up";
			lastScrollY = window.scrollY;

			sendEvent({
				eventType: "scroll",
				direction,
				scrollY: window.scrollY,
			});
		},
		{ passive: true },
	);

	// Keyboard events (special keys only)
	document.addEventListener(
		"keydown",
		(e) => {
			// Only capture special keys (Enter, Escape, Tab, Arrow keys, F keys, etc.)
			const specialKeys = [
				"Enter",
				"Escape",
				"Tab",
				"Backspace",
				"Delete",
				"ArrowUp",
				"ArrowDown",
				"ArrowLeft",
				"ArrowRight",
				"Home",
				"End",
				"PageUp",
				"PageDown",
			];
			const isFKey = e.key.match(/^F\d+$/);
			const hasModifier = e.ctrlKey || e.metaKey || e.altKey;

			if (specialKeys.includes(e.key) || isFKey || hasModifier) {
				sendEvent({
					eventType: "keypress",
					key: e.key,
					code: e.code,
					ctrlKey: e.ctrlKey,
					altKey: e.altKey,
					metaKey: e.metaKey,
					shiftKey: e.shiftKey,
					element: lastFocusedElement,
				});
			}
		},
		true,
	);

	// Page load event
	if (window === window.top) {
		window.addEventListener("load", () => {
			sendEvent({
				eventType: "pageload",
				pageUrl: window.location.href,
				pageTitle: document.title,
			});
		});

		// SPA navigation detection via History API
		const originalPushState = history.pushState;
		const originalReplaceState = history.replaceState;

		history.pushState = function (...args) {
			originalPushState.apply(this, args);
			sendEvent({
				eventType: "navigation",
				navigationType: "pushState",
				url: window.location.href,
				pageTitle: document.title,
			});
		};

		history.replaceState = function (...args) {
			originalReplaceState.apply(this, args);
			sendEvent({
				eventType: "navigation",
				navigationType: "replaceState",
				url: window.location.href,
				pageTitle: document.title,
			});
		};

		window.addEventListener("popstate", () => {
			sendEvent({
				eventType: "navigation",
				navigationType: "popstate",
				url: window.location.href,
				pageTitle: document.title,
			});
		});
	}

	// Title change detection via MutationObserver
	if (window === window.top) {
		const titleObserver = new MutationObserver(() => {
			sendEvent({
				eventType: "titlechange",
				pageTitle: document.title,
				pageUrl: window.location.href,
			});
		});

		const titleEl = document.querySelector("title");
		if (titleEl) {
			titleObserver.observe(titleEl, {
				childList: true,
				characterData: true,
				subtree: true,
			});
		}
	}

	console.debug("[Postmortem] DOM event capture initialized");
})();
