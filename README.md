# Postmortem

Chrome extension — the black box for your browser. Screen recording + network logs + DOM steps + environment info, one-click bug reports.

## Features

- **Screen + tab recording** with MediaRecorder (WebM)
- **DOM Action Capture**: clicks, inputs, focus, scrolls, keypresses, navigation
- **Network Logging**: full request/response with headers, body, timing, initiator, size
- **Step Generation**: human-readable test steps with element selectors
- **Environment Snapshot**: browser, OS, screen, viewport, CPU, memory, network, locale
- **Copy as cURL** for any network request
- **Export**: HTML, Markdown, JSON, ZIP
- **Auto-save to folder**: each session in its own folder via File System Access API
- **History**: browse, rename, delete past sessions

## Installation

### Load as Unpacked Extension (Development)

1. Open Chrome and navigate to `chrome://extensions`
2. Enable **Developer mode** (toggle in top-right corner)
3. Click **Load unpacked**
4. Select the `extension/` folder from this project
5. The Postmortem icon will appear in your toolbar

### Build for Distribution

```bash
npm run zip
```

This creates `postmortem-extension.zip` ready for Chrome Web Store upload.

## Usage

1. Click the **Postmortem** icon in your Chrome toolbar
2. Click **Start Recording**
3. Perform your test actions on the web page
4. Click **Stop Recording**
5. View the report with video, steps, network, and environment info
6. Export as HTML / Markdown / JSON / ZIP, or copy any request as cURL

## Extension Structure

```
extension/
├── manifest.json              # Chrome MV3 manifest
├── background/
│   └── service-worker.js      # Session management, network capture
├── content/
│   ├── content-script.js      # DOM event + environment capture
│   └── network-interceptor.js # fetch/XHR monkey-patch
├── offscreen/
│   └── offscreen.*            # MediaRecorder host (MV3 offscreen doc)
├── pages/
│   ├── recorder.*             # Popup UI (start/stop)
│   ├── onboarding.*           # First-run setup
│   └── report.*               # History, report viewer, environment tab
├── shared/
│   ├── utils.js               # Shared utilities
│   ├── step-generator.js      # Action → Step conversion
│   ├── video-store.js         # IndexedDB video storage
│   └── file-store.js          # File System Access API wrapper
└── icons/
    └── icon*.png
```

## Permissions

- `storage` — Save recording history
- `tabs` / `activeTab` — Access current tab info
- `scripting` — Inject content scripts
- `downloads` — Export report files
- `webRequest` — Log API requests
- `tabCapture` — Record tab content
- `offscreen` — MediaRecorder host (MV3 constraint)
- `<all_urls>` — Capture events on any website

## Data Storage

- **Video blobs**: IndexedDB (`PostmortemVideos` database)
- **Session metadata**: `chrome.storage.local` (persists across browser restarts)
- **File System handles**: IndexedDB (`PostmortemFileStore`) — retains folder access across sessions
- **Auto-migration**: sessions from the previous `Inviv Cord` name are migrated on first run

## Notes

- Video capture requires user permission each time (Chrome security policy)
- File System Access requires Chrome 86+
- Session data persists across browser restarts

## License

MIT
