# 📖 Source Code Guide — Postmortem

> **Postmortem** is a Chrome Extension that acts as a black box for your browser: tab screen recording, DOM action capture, network request logging, and environment snapshots — all in one click.

---

## Table of Contents

1. [Architecture Overview](#1-architecture-overview)
2. [Directory Structure](#2-directory-structure)
3. [Core Workflows](#3-core-workflows)
4. [Module Deep Dive](#4-module-deep-dive)
5. [Message System](#5-message-system)
6. [Data Storage](#6-data-storage)
7. [Setup & Development](#7-setup--development)
8. [Contributing Guide](#8-contributing-guide)
9. [Troubleshooting](#9-troubleshooting)

---

## 1. Architecture Overview

Postmortem uses a **Chrome Extension Manifest V3** architecture with 5 main layers:

```
┌─────────────────────────────────────────────────────────┐
│                    Popup (recorder.html)                 │
│               Start/Stop Recording Interface             │
├─────────────────────────────────────────────────────────┤
│                Service Worker (Background)                │
│      Session orchestration, network merge, storage       │
├──────────────────┬──────────────────────────────────────┤
│  Content Script  │        Offscreen Document             │
│  (DOM + Network) │     (MediaRecorder for video)         │
├──────────────────┴──────────────────────────────────────┤
│               Report Page (report.html)                  │
│     History browser, video player, steps/network/env     │
├─────────────────────────────────────────────────────────┤
│                   Shared Modules                         │
│   VideoStore · FileStore · StepGenerator · Utils         │
└─────────────────────────────────────────────────────────┘
```

### Design Principles

- **No build step required** — Extension runs directly from source, no bundler needed
- **MV3 compliant** — Uses Service Worker instead of background page, Offscreen Document for MediaRecorder
- **Offline-first** — All data stored locally (IndexedDB + chrome.storage + File System Access API)
- **Auto-migration** — Automatically migrates data from the old "Inviv Cord" name to "Postmortem"

---

## 2. Directory Structure

```
extension/
├── manifest.json                 # Chrome MV3 manifest — permissions, scripts declaration
├── background/
│   └── service-worker.js         # ⭐ Central brain — orchestrates entire recording session
├── content/
│   ├── content-script.js         # ⭐ Runs in each tab — captures DOM events + network
│   ├── network-interceptor.js    # Runs in MAIN world — intercepts fetch/XHR
│   └── region-selector.js        # Crop region overlay (macOS Cmd+Shift+5 style)
├── offscreen/
│   ├── offscreen.html            # Host document for MediaRecorder
│   └── offscreen.js              # Records tab video via MediaRecorder API
├── pages/
│   ├── recorder.html/css/js      # Popup UI — Start/Stop button, settings
│   ├── report.html/css/js        # ⭐ Report viewer — video, steps, network, export
│   ├── onboarding.html/css/js    # First-run setup screen (folder picker)
│   └── control.html/css/js       # Auxiliary control panel
├── shared/
│   ├── utils.js                  # Common utilities (escapeHtml, formatDuration)
│   ├── step-generator.js         # Converts actions → human-readable test steps
│   ├── video-store.js            # IndexedDB wrapper for video blobs
│   ├── file-store.js             # File System Access API wrapper
│   ├── download-manager.js       # Session file save manager
│   └── onboarding-store.js       # Onboarding state tracker
├── vendor/
│   └── jszip.min.js              # ZIP library for export
└── icons/
    └── icon*.png/svg             # Extension icons in various sizes
```

---

## 3. Core Workflows

### 3.1 Starting a Recording

```
User clicks "Start Recording" (recorder.js)
    │
    ├─→ Check if tab is recordable (not chrome://, about://, etc.)
    │
    ├─→ If video enabled: chrome.tabCapture.getMediaStreamId()
    │       └─→ Send streamId to Service Worker
    │
    └─→ Send START_RECORDING message → Service Worker
            │
            ├─→ Create new session (generateId, startTime, tabId)
            ├─→ Inject content-script.js into the tab
            ├─→ If streamId present: create Offscreen Document → start MediaRecorder
            ├─→ Get tab info (URL, title)
            ├─→ Send GET_ENVIRONMENT → Content Script → receive environment info
            ├─→ Set badge to red "REC"
            └─→ Start keep-alive interval (20s) to keep SW alive
```

### 3.2 During Recording

```
Content Script (content-script.js):
    ├─→ Captures click, input, focus, scroll, keypress, submit, navigation
    ├─→ Each event → sends DOM_EVENT → Service Worker → pushed to actions[]
    └─→ PerformanceObserver monitors all resource loads

Network Interceptor (network-interceptor.js — MAIN world):
    ├─→ Monkey-patches window.fetch → captures method, headers, body, response
    ├─→ Monkey-patches XMLHttpRequest → captures method, headers, body, response
    └─→ Sends data via window.postMessage → Content Script receives and buffers

Service Worker (service-worker.js):
    ├─→ webRequest.onBeforeRequest → records request start
    ├─→ webRequest.onCompleted → records status, duration
    └─→ webRequest.onErrorOccurred → records errors

Offscreen Document (offscreen.js):
    └─→ MediaRecorder continuously records video (1s/chunk)
```

### 3.3 Stopping a Recording

```
User clicks "Stop Recording" (recorder.js)
    │
    └─→ Send STOP_RECORDING → Service Worker
            │
            ├─→ Stop MediaRecorder → Offscreen saves video blob to IndexedDB
            ├─→ Send GET_NETWORK_DATA → Content Script → receive network buffer
            ├─→ Merge webRequest entries + content script entries
            │       └─→ Match by URL + timestamp (±2s window)
            ├─→ Build session object (actions, apiRequests, environment, video info)
            ├─→ Save session to chrome.storage.local
            ├─→ Clear "REC" badge
            └─→ Return session → Popup opens Report page
                    │
                    └─→ Report page auto-saves to folder (if configured)
```

### 3.4 Viewing a Report

```
Report Page (report.html):
    ├─→ Load history from chrome.storage.local
    ├─→ Sidebar displays recording list
    ├─→ Click recording → load session data
    │       ├─→ Video: load from IndexedDB (VideoStore) or FileStore
    │       ├─→ Steps: generateSteps(actions) → display timeline
    │       ├─→ Network: display table with type filter, search, errors only
    │       └─→ Environment: display browser, OS, screen, viewport, ...
    └─→ Export: HTML / Markdown / JSON / ZIP
```

---

## 4. Module Deep Dive

### 4.1 Service Worker (`background/service-worker.js`)

**Role:** Central brain — orchestrates the entire recording lifecycle.

**Core state:**
```javascript
let recordingState = {
    isRecording: false,      // Currently recording?
    sessionId: null,         // Current session ID
    startTime: null,         // Start timestamp
    tabId: null,             // Tab being recorded
    actions: [],             // Array of DOM events
    apiRequests: [],         // Array of completed network requests
    pendingRequests: Map,    // Requests awaiting response
    videoStreamId: null,     // Stream ID for video capture
    environment: null,       // Environment info snapshot
};
```

**Key functions:**

| Function | Description |
|----------|-------------|
| `startRecording(tabId, streamId)` | Initialize session, inject content script, start video |
| `stopRecording()` | Stop video, merge network data, build session object, save |
| `handleDomEvent(data, sender)` | Receive DOM event from content script, push to actions[] |
| `mergeNetworkData(webRequest, content, startTime)` | ⭐ Merge two network data sources (webRequest API + content script) |
| `saveSession(session)` | Save session to chrome.storage.local (max 50 sessions) |
| `ensureOffscreenDocument()` | Create offscreen document for video recording |
| `setupWebRequestListeners()` | Register webRequest API listeners |

**Network data merge algorithm:**
```
1. Content script entries are the primary source (reliable, always captured)
2. webRequest entries supplement with method, status info
3. Matching: same URL + timestamp difference < 2 seconds
4. Unmatched entries → added separately
5. Final sort by timestamp
```

### 4.2 Content Script (`content/content-script.js`)

**Role:** Runs in each web page's context — captures DOM events and network data.

**Contains 2 independent IIFEs:**

#### Network Monitoring (runs first)
- Uses `PerformanceObserver` to monitor all resource loads
- Receives method info from network-interceptor via `window.postMessage`
- Buffer max: 10,000 entries
- Detail cache max: 5,000 entries
- Fallback: polls `performance.getEntriesByType("resource")` every 2s

#### DOM Event Capture
- **Click:** Captures all click events (capture phase)
- **Input:** Debounced 300ms per element — only sends after user stops typing
- **Focus:** Only captures focus on INPUT, TEXTAREA, SELECT
- **Submit:** Captures form submissions
- **Scroll:** Throttled 500ms — records direction (up/down)
- **Keypress:** Only captures special keys (Enter, Escape, Tab, Arrow, F-keys) or modifier combos (Ctrl, Alt, Cmd)
- **Navigation:** Monkey-patches `history.pushState/replaceState` + listens `popstate` for SPA support
- **Title change:** MutationObserver on `<title>` element

**Element info extraction:**
```javascript
getElementInfo(el) → {
    tag, id, classes, type, name, role, ariaLabel,
    placeholder, href, text, value,
    selector,    // Auto-built CSS selector
    label,       // Human-readable label (aria-label > title > text > placeholder > name)
    context,     // Parent context (form, nav, header, dialog, ...)
    pageUrl, pageTitle
}
```

### 4.3 Network Interceptor (`content/network-interceptor.js`)

**Role:** Runs in **MAIN world** (not isolated world) to intercept fetch/XHR.

**Why MAIN world?**
- Content scripts run in an isolated world and cannot monkey-patch `window.fetch`
- MAIN world runs in the same context as the page → can override fetch/XHR
- Communicates with content script via `window.postMessage`

**Fetch interception:**
```
window.fetch = function(input, init) {
    1. Extract method, url, requestHeaders, requestBody
    2. postMessage({ _ic: "method", url, method })  // Send immediately
    3. Call original fetch
    4. When response arrives → clone response → read body
    5. postMessage({ _ic: "detail", ... })  // Send full details
}
```

**XMLHttpRequest interception:**
```
XMLHttpRequest.prototype.open → store method, url
XMLHttpRequest.prototype.setRequestHeader → store headers
XMLHttpRequest.prototype.send → store body, listen loadend → send detail
```

**Limits:**
- Body max: 100KB (truncated if larger)
- Only reads response body for text-based content types (json, text, xml, html, css, form-urlencoded)
- Binary content → records `[Binary: content-type]`

### 4.4 Region Selector (`content/region-selector.js`)

**Role:** Crop region overlay similar to macOS Cmd+Shift+5.

- Default: 80% of viewport, centered
- 4 corner handles + 4 edge handles for resizing
- Drag frame to move
- Displays dimensions (width × height)
- Min size: 80px

**Message API:**
- `GET_REGION_COORDS` → returns `{ x, y, w, h, viewportW, viewportH }`
- `REMOVE_REGION_OVERLAY` → removes overlay
- `SHOW_REGION_OVERLAY` → re-shows overlay

### 4.5 Offscreen Document (`offscreen/offscreen.js`)

**Role:** Hosts MediaRecorder API (MV3 does not allow MediaRecorder in Service Workers).

**Flow:**
1. Service Worker creates offscreen document
2. Sends `OFFSCREEN_START_VIDEO` with streamId
3. Offscreen uses `navigator.mediaDevices.getUserMedia` with `chromeMediaSource: "tab"`
4. Creates MediaRecorder (VP9 if supported, fallback to WebM)
5. Records data every 1 second
6. On `OFFSCREEN_STOP_VIDEO`:
   - Stops MediaRecorder
   - Creates Blob from chunks
   - Saves to IndexedDB via VideoStore
   - Returns metadata (size, mimeType)

**Video configuration:**
- Codec: VP9 (preferred) or VP8
- Bitrate: 2.5 Mbps
- Format: WebM
- Chunk interval: 1 second

### 4.6 Recorder Popup (`pages/recorder.js`)

**Role:** Popup interface when clicking the extension icon.

**Flow:**
1. Check onboarding → redirect if not completed
2. Load settings from Service Worker
3. Get current tab info
4. Check recording status
5. If recording → show timer + stats

**Settings:**
- `captureVideo` — Enable/disable video recording (default: on)
- `captureApi` — Enable/disable network logging (default: on)
- Folder auto-save — Displays selected folder
- Re-run Setup — Re-runs onboarding flow

### 4.7 Report Page (`pages/report.js`)

**Role:** Detailed report viewer — this is the largest module.

**Tabs:**
- **Network:** Network request table with type filters (Fetch/XHR, Doc, CSS, JS, Font, Img, Media, Socket, Wasm), search, errors only. Click row → view details (headers, body, response). Copy as cURL.
- **Steps:** Action timeline, copy to clipboard
- **Environment:** Browser, OS, screen, viewport, CPU, memory, network, locale info
- **Export:** Save to Folder, HTML, Markdown, JSON, ZIP

**Sidebar:** Recording history list — rename, delete, click to view.

### 4.8 Step Generator (`shared/step-generator.js`)

**Role:** Converts raw action arrays into human-readable test steps.

**Input:** `actions[]` — array of DOM events from recording
**Output:** `steps[]` — array of test steps with descriptions

**Conversion examples:**
```
click + element.label="Login"     → 'Nhấp "Login"'
input + element.label="Email"     → 'Nhập "user@example.com" vào Email'
keypress + key="Enter"            → 'Nhấn Enter'
scroll + direction="down"         → 'Cuộn xuống'
navigation + url="..."            → 'Điều hướng đến: ...'
```

> **Note:** Step descriptions are currently generated in Vietnamese. See `step-generator.js` for localization.

**Export formats:**
- `stepsToText()` — Plain text
- `stepsToMarkdown()` — Markdown with metadata
- `stepsToHtml()` — Standalone HTML report

### 4.9 Video Store (`shared/video-store.js`)

**Role:** IndexedDB wrapper for video blob storage.

**Database:** `PostmortemVideos` (version 2)
**Stores:** `videos` (keyPath: sessionId), `config`

**API:**
```javascript
VideoStore.saveVideo(sessionId, blob, mimeType)  // Save video
VideoStore.getVideo(sessionId)                     // Get video
VideoStore.deleteVideo(sessionId)                  // Delete video
VideoStore.hasVideo(sessionId)                     // Check existence
```

**Auto-migration:** Automatically migrates from `InvivCordVideos` → `PostmortemVideos` on first DB open.

### 4.10 File Store (`shared/file-store.js`)

**Role:** File System Access API wrapper — saves session files to a local directory.

**Database:** `PostmortemFileStore` (version 1) — stores DirectoryHandle

**Directory structure:**
```
📁 [User-chosen directory]/
├── session-2026-04-29T10-30-00/
│   ├── video.webm
│   ├── report.html
│   └── session.json
├── session-2026-04-29T11-00-00/
│   ├── video.webm
│   ├── report.html
│   └── session.json
└── ...
```

**API:**
```javascript
FileStore.pickDirectory()              // Onboarding: user picks directory
FileStore.hasDirectory()               // Check if setup is complete
FileStore.getDirectoryName()           // Get directory name (for display)
FileStore.saveSession({...})           // Save video + report + json
FileStore.loadVideo(folderName)        // Load video blob
FileStore.loadSessionJson(folderName)  // Load session data
FileStore.listSessions()              // List all session folders
FileStore.deleteSession(folderName)    // Delete session folder
FileStore.renameSession(old, new)      // Rename (copy + delete)
FileStore.scanAllSessions()            // Scan all folders, read metadata
FileStore.checkPermission()            // Check directory access permission
FileStore.requestPermission()          // Request permission (requires user gesture)
```

**Auto-migration:** Automatically migrates from `InvivCordFileStore` → `PostmortemFileStore`.

---

## 5. Message System

The extension communicates between components via `chrome.runtime.sendMessage` and `chrome.tabs.sendMessage`.

### Message Types

| Message | From → To | Description |
|---------|-----------|-------------|
| `START_RECORDING` | Popup → SW | Start recording (tabId, streamId) |
| `STOP_RECORDING` | Popup → SW | Stop recording |
| `GET_STATUS` | Popup → SW | Get recording status |
| `DOM_EVENT` | Content → SW | Send DOM event (click, input, ...) |
| `GET_HISTORY` | Report → SW | Get recording list |
| `GET_SESSION` | Report → SW | Get session data by ID |
| `DELETE_SESSION` | Report → SW | Delete session |
| `SAVE_SESSION` | Report → SW | Save session |
| `GET_SETTINGS` | Popup → SW | Get settings |
| `UPDATE_SETTINGS` | Popup → SW | Update settings |
| `GET_NETWORK_DATA` | SW → Content | Get network buffer from content script |
| `CLEAR_NETWORK_DATA` | SW → Content | Clear network buffer |
| `GET_ENVIRONMENT` | SW → Content | Get environment info |
| `OFFSCREEN_START_VIDEO` | SW → Offscreen | Start video recording |
| `OFFSCREEN_STOP_VIDEO` | SW → Offscreen | Stop video recording |
| `GET_REGION_COORDS` | Popup → Content | Get crop region coordinates |
| `REMOVE_REGION_OVERLAY` | Popup → Content | Remove crop overlay |
| `SHOW_REGION_OVERLAY` | Popup → Content | Show crop overlay |

### Window Messages (MAIN world ↔ Content Script)

| Message `_ic` | Description |
|----------------|-------------|
| `method` | Network interceptor sends method + URL |
| `detail` | Network interceptor sends full request/response detail |

---

## 6. Data Storage

### 6.1 chrome.storage.local

| Key | Data | Limit |
|-----|------|-------|
| `recordings` | Array of session metadata (id, title, url, duration, ...) | Max 50 entries |
| `session_{id}` | Full session data (actions, apiRequests, environment) | — |
| `settings` | User settings (captureVideo, captureApi, videoFolder) | — |

### 6.2 IndexedDB

| Database | Store | Data |
|----------|-------|------|
| `PostmortemVideos` | `videos` | Video blobs (keyPath: sessionId) |
| `PostmortemVideos` | `config` | Video store configuration |
| `PostmortemFileStore` | `handles` | DirectoryHandle for File System Access |

### 6.3 File System Access API

```
📁 User-chosen directory/
└── session-YYYY-MM-DDTHH-MM-SS/
    ├── video.webm          # Video recording
    ├── report.html         # Standalone HTML report
    └── session.json        # Full session data + metadata
```

---

## 7. Setup & Development

### 7.1 Requirements

- **Chrome** version 86+ (File System Access API required)
- **Developer mode** enabled in chrome://extensions

### 7.2 Development Setup

```bash
# Clone the repo
git clone <repo-url>
cd inviv_cord

# No npm install needed — extension runs directly from source
# Load the extension:
# 1. Open chrome://extensions
# 2. Enable Developer mode
# 3. Click "Load unpacked"
# 4. Select the extension/ folder
```

### 7.3 Build for Distribution

```bash
npm run zip
# Creates postmortem-extension.zip ready for Chrome Web Store upload
```

### 7.4 Debugging

**Service Worker:**
- chrome://extensions → Postmortem → click "Service worker" link → opens DevTools

**Content Script:**
- Open DevTools on the tab being recorded → Console → filter `[Postmortem]`

**Offscreen Document:**
- chrome://extensions → Postmortem → click "offscreen.html" link (visible during recording)

**Popup:**
- Right-click extension icon → "Inspect popup"

**Report Page:**
- Open DevTools normally on the report tab

### 7.5 Code Conventions

- **No bundler** — All JS runs directly, ES modules used for report page
- **IIFE pattern** — Content scripts and shared modules use IIFEs to avoid conflicts
- **Global exposure** — Shared modules expose APIs via `globalThis` / `self` / `window`
- **Console logging** — Prefixed with `[SW]`, `[Postmortem]`, `[Offscreen]`, `[Recorder]`, `[Report]`
- **Error handling** — Always try-catch, log warnings, never crash the extension

---

## 8. Contributing Guide

### 8.1 Adding a New Event Type

1. **Content Script** (`content/content-script.js`):
   - Add event listener in the "DOM Event Capture" IIFE
   - Call `sendEvent({ eventType: "your_type", ... })`

2. **Step Generator** (`shared/step-generator.js`):
   - Add a case in the `generateSteps()` switch statement
   - Create a `generateYourTypeDescription(action)` function

### 8.2 Adding a New Export Format

1. **Report Page** (`pages/report.html`):
   - Add a button in the Export tab

2. **Report JS** (`pages/report.js`):
   - Add event listener for the button
   - Implement the export function

### 8.3 Adding New Network Details

1. **Network Interceptor** (`content/network-interceptor.js`):
   - Add field to the `detail` message

2. **Content Script** (`content/content-script.js`):
   - Handle the new field in `processNetworkEntry()`

3. **Report Page** (`pages/report.js`):
   - Display the new field in the network detail panel

### 8.4 Adding a New Tab in Report

1. Add a tab button in `report.html` (`.main-tabs`)
2. Add panel content (`.main-tab-panel[data-tab="your-tab"]`)
3. Tab switching is handled automatically by the existing JS

---

## 9. Troubleshooting

### Video not recording

- **Cause:** Chrome requires permission each time for tab capture
- **Fix:** Make sure to click "Allow" when Chrome prompts for permission
- **Fallback:** Recording still works without video (DOM + network only)

### Network requests missing method

- **Cause:** Network interceptor hasn't sent method info before PerformanceObserver catches the entry
- **Fix:** The merge system will supplement method from webRequest API

### Extension shows "Service worker inactive"

- **Cause:** Chrome automatically kills SW after 30s of inactivity
- **Fix:** Keep-alive interval (20s) is already implemented in `startRecording()`

### File System Access loses permission

- **Cause:** After Chrome restart, directory access permission needs to be re-granted
- **Fix:** Extension auto-detects and requests permission when needed (requires user gesture)

### Data from old "Inviv Cord" name

- **Fix:** Auto-migration runs automatically when VideoStore or FileStore opens for the first time
- Old databases (`InvivCordVideos`, `InvivCordFileStore`) are migrated and deleted

---

## Permissions Explained

| Permission | Reason |
|------------|--------|
| `storage` | Save recording history and settings |
| `tabs` / `activeTab` | Get current tab information |
| `scripting` | Inject content scripts into tabs |
| `downloads` | Export report files |
| `webRequest` | Log network requests (method, status, timing) |
| `tabCapture` | Record tab video content |
| `offscreen` | Host MediaRecorder (MV3 requirement) |
| `<all_urls>` | Capture events on any website |

---

*This documentation was generated based on Postmortem Extension source code version 1.0.0.*
