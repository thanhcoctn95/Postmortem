# 📖 Hướng Dẫn Sử Dụng Source Code — Postmortem

> **Postmortem** là Chrome Extension hoạt động như hộp đen (black box) cho trình duyệt: quay màn hình tab, ghi nhận thao tác DOM, log network request, chụp thông tin môi trường — tất cả trong một lần click.

---

## Mục Lục

1. [Tổng Quan Kiến Trúc](#1-tổng-quan-kiến-trúc)
2. [Cấu Trúc Thư Mục](#2-cấu-trúc-thư-mục)
3. [Luồng Hoạt Động Chính](#3-luồng-hoạt-động-chính)
4. [Chi Tiết Từng Module](#4-chi-tiết-từng-module)
5. [Hệ Thống Message](#5-hệ-thống-message)
6. [Lưu Trữ Dữ Liệu](#6-lưu-trữ-dữ-liệu)
7. [Cài Đặt & Phát Triển](#7-cài-đặt--phát-triển)
8. [Hướng Dẫn Đóng Góp](#8-hướng-dẫn-đóng-góp)
9. [Xử Lý Sự Cố](#9-xử-lý-sự-cố)

---

## 1. Tổng Quan Kiến Trúc

Postmortem sử dụng kiến trúc **Chrome Extension Manifest V3** với 5 lớp chính:

```
┌─────────────────────────────────────────────────────────┐
│                    Popup (recorder.html)                │
│              Giao diện Start/Stop Recording              │
├─────────────────────────────────────────────────────────┤
│                Service Worker (Background)               │
│     Điều phối session, merge network data, lưu trữ      │
├──────────────────┬──────────────────────────────────────┤
│  Content Script  │        Offscreen Document            │
│  (DOM + Network) │     (MediaRecorder cho video)        │
├──────────────────┴──────────────────────────────────────┤
│              Report Page (report.html)                   │
│    Xem lịch sử, phát video, xem steps/network/env       │
├─────────────────────────────────────────────────────────┤
│                  Shared Modules                          │
│  VideoStore · FileStore · StepGenerator · Utils          │
└─────────────────────────────────────────────────────────┘
```

### Nguyên tắc thiết kế

- **Không cần build step** — Extension chạy trực tiếp từ source, không cần bundler
- **MV3 compliant** — Dùng Service Worker thay vì background page, Offscreen Document cho MediaRecorder
- **Offline-first** — Tất cả dữ liệu lưu local (IndexedDB + chrome.storage + File System Access API)
- **Auto-migration** — Tự động migrate dữ liệu từ tên cũ "Inviv Cord" sang "Postmortem"

---

## 2. Cấu Trúc Thư Mục

```
extension/
├── manifest.json                 # Chrome MV3 manifest — khai báo permissions, scripts
├── background/
│   └── service-worker.js         # ⭐ Bộ não chính — điều phối toàn bộ recording session
├── content/
│   ├── content-script.js         # ⭐ Chạy trong mỗi tab — bắt DOM events + network
│   ├── network-interceptor.js    # Chạy trong MAIN world — intercept fetch/XHR
│   └── region-selector.js        # Overlay chọn vùng crop (kiểu Cmd+Shift+5)
├── offscreen/
│   ├── offscreen.html            # Host document cho MediaRecorder
│   └── offscreen.js              # Quay video tab qua MediaRecorder API
├── pages/
│   ├── recorder.html/css/js      # Popup UI — nút Start/Stop, settings
│   ├── report.html/css/js        # ⭐ Trang xem báo cáo — video, steps, network, export
│   ├── onboarding.html/css/js    # Màn hình setup lần đầu (chọn thư mục lưu)
│   └── control.html/css/js       # Control panel phụ
├── shared/
│   ├── utils.js                  # Hàm tiện ích chung (escapeHtml, formatDuration)
│   ├── step-generator.js         # Chuyển actions → human-readable steps
│   ├── video-store.js            # IndexedDB wrapper cho video blobs
│   ├── file-store.js             # File System Access API wrapper
│   ├── download-manager.js       # Quản lý lưu file session
│   └── onboarding-store.js       # Trạng thái onboarding
├── vendor/
│   └── jszip.min.js              # Thư viện ZIP cho export
└── icons/
    └── icon*.png/svg             # Icon extension các kích thước
```

---

## 3. Luồng Hoạt Động Chính

### 3.1 Bắt Đầu Recording

```
User click "Start Recording" (recorder.js)
    │
    ├─→ Kiểm tra tab có recordable không (không phải chrome://, about:, ...)
    │
    ├─→ Nếu bật video: chrome.tabCapture.getMediaStreamId()
    │       └─→ Gửi streamId cho Service Worker
    │
    └─→ Gửi message START_RECORDING → Service Worker
            │
            ├─→ Tạo session mới (generateId, startTime, tabId)
            ├─→ Inject content-script.js vào tab
            ├─→ Nếu có streamId: tạo Offscreen Document → bắt đầu MediaRecorder
            ├─→ Lấy thông tin tab (URL, title)
            ├─→ Gửi GET_ENVIRONMENT → Content Script → nhận environment info
            ├─→ Bật badge "REC" đỏ
            └─→ Bắt đầu keep-alive interval (20s) để giữ SW sống
```

### 3.2 Trong Quá Trình Recording

```
Content Script (content-script.js):
    ├─→ Bắt click, input, focus, scroll, keypress, submit, navigation
    ├─→ Mỗi event → gửi DOM_EVENT → Service Worker → push vào actions[]
    └─→ PerformanceObserver theo dõi tất cả resource loads

Network Interceptor (network-interceptor.js — MAIN world):
    ├─→ Monkey-patch window.fetch → bắt method, headers, body, response
    ├─→ Monkey-patch XMLHttpRequest → bắt method, headers, body, response
    └─→ Gửi data qua window.postMessage → Content Script nhận và buffer

Service Worker (service-worker.js):
    ├─→ webRequest.onBeforeRequest → ghi nhận request bắt đầu
    ├─→ webRequest.onCompleted → ghi nhận status, duration
    └─→ webRequest.onErrorOccurred → ghi nhận lỗi

Offscreen Document (offscreen.js):
    └─→ MediaRecorder ghi video liên tục (1s/chunk)
```

### 3.3 Dừng Recording

```
User click "Stop Recording" (recorder.js)
    │
    └─→ Gửi STOP_RECORDING → Service Worker
            │
            ├─→ Dừng MediaRecorder → Offscreen lưu video blob vào IndexedDB
            ├─→ Gửi GET_NETWORK_DATA → Content Script → nhận network buffer
            ├─→ Merge webRequest entries + content script entries
            │       └─→ Match theo URL + timestamp (±2s window)
            ├─→ Tạo session object (actions, apiRequests, environment, video info)
            ├─→ Lưu session vào chrome.storage.local
            ├─→ Xóa badge "REC"
            └─→ Trả về session → Popup mở Report page
                    │
                    └─→ Report page tự động save to folder (nếu đã setup)
```

### 3.4 Xem Báo Cáo

```
Report Page (report.html):
    ├─→ Load history từ chrome.storage.local
    ├─→ Sidebar hiển thị danh sách recordings
    ├─→ Click recording → load session data
    │       ├─→ Video: load từ IndexedDB (VideoStore) hoặc FileStore
    │       ├─→ Steps: generateSteps(actions) → hiển thị timeline
    │       ├─→ Network: hiển thị bảng với filter theo type, search, errors
    │       └─→ Environment: hiển thị browser, OS, screen, viewport, ...
    └─→ Export: HTML / Markdown / JSON / ZIP
```

---

## 4. Chi Tiết Từng Module

### 4.1 Service Worker (`background/service-worker.js`)

**Vai trò:** Bộ não trung tâm — điều phối toàn bộ recording lifecycle.

**State chính:**
```javascript
let recordingState = {
    isRecording: false,      // Đang recording?
    sessionId: null,         // ID session hiện tại
    startTime: null,         // Timestamp bắt đầu
    tabId: null,             // Tab đang record
    actions: [],             // Mảng DOM events
    apiRequests: [],         // Mảng network requests (đã hoàn thành)
    pendingRequests: Map,    // Requests đang chờ response
    videoStreamId: null,     // Stream ID cho video
    environment: null,       // Thông tin môi trường
};
```

**Các hàm quan trọng:**

| Hàm | Mô tả |
|-----|--------|
| `startRecording(tabId, streamId)` | Khởi tạo session, inject content script, bắt đầu video |
| `stopRecording()` | Dừng video, merge network data, tạo session object, lưu |
| `handleDomEvent(data, sender)` | Nhận DOM event từ content script, push vào actions[] |
| `mergeNetworkData(webRequest, content, startTime)` | ⭐ Merge 2 nguồn network data (webRequest API + content script) |
| `saveSession(session)` | Lưu session vào chrome.storage.local (giới hạn 50 sessions) |
| `ensureOffscreenDocument()` | Tạo offscreen document cho video recording |
| `setupWebRequestListeners()` | Đăng ký listeners cho webRequest API |

**Thuật toán merge network data:**
```
1. Content script entries là nguồn chính (đáng tin cậy, luôn có)
2. webRequest entries bổ sung thêm method, status
3. Match: cùng URL + timestamp chênh lệch < 2 giây
4. Entries không match → thêm riêng
5. Sort theo timestamp
```

### 4.2 Content Script (`content/content-script.js`)

**Vai trò:** Chạy trong context của mỗi web page — bắt DOM events và network data.

**Gồm 2 IIFE độc lập:**

#### Network Monitoring (chạy trước)
- Dùng `PerformanceObserver` theo dõi tất cả resource loads
- Nhận method info từ network-interceptor qua `window.postMessage`
- Buffer tối đa 10,000 entries
- Detail cache tối đa 5,000 entries
- Fallback: poll `performance.getEntriesByType("resource")` mỗi 2s

#### DOM Event Capture
- **Click:** Bắt tất cả click events (capture phase)
- **Input:** Debounce 300ms per element — chỉ gửi sau khi user ngừng gõ
- **Focus:** Chỉ bắt focus vào INPUT, TEXTAREA, SELECT
- **Submit:** Bắt form submit
- **Scroll:** Throttle 500ms — ghi direction (up/down)
- **Keypress:** Chỉ bắt phím đặc biệt (Enter, Escape, Tab, Arrow, F-keys) hoặc có modifier (Ctrl, Alt, Cmd)
- **Navigation:** Monkey-patch `history.pushState/replaceState` + listen `popstate` cho SPA
- **Title change:** MutationObserver trên `<title>` element

**Element info extraction:**
```javascript
getElementInfo(el) → {
    tag, id, classes, type, name, role, ariaLabel,
    placeholder, href, text, value,
    selector,    // CSS selector tự build
    label,       // Human-readable label (aria-label > title > text > placeholder > name)
    context,     // Parent context (form, nav, header, dialog, ...)
    pageUrl, pageTitle
}
```

### 4.3 Network Interceptor (`content/network-interceptor.js`)

**Vai trò:** Chạy trong **MAIN world** (không phải isolated world) để intercept fetch/XHR.

**Tại sao cần MAIN world?**
- Content script chạy trong isolated world, không thể monkey-patch `window.fetch`
- MAIN world chạy cùng context với page → có thể override fetch/XHR
- Giao tiếp với content script qua `window.postMessage`

**Intercept fetch:**
```
window.fetch = function(input, init) {
    1. Trích method, url, requestHeaders, requestBody
    2. postMessage({ _ic: "method", url, method })  // Gửi ngay
    3. Gọi fetch gốc
    4. Khi response về → clone response → đọc body
    5. postMessage({ _ic: "detail", ... })  // Gửi đầy đủ
}
```

**Intercept XMLHttpRequest:**
```
XMLHttpRequest.prototype.open → lưu method, url
XMLHttpRequest.prototype.setRequestHeader → lưu headers
XMLHttpRequest.prototype.send → lưu body, listen loadend → gửi detail
```

**Giới hạn:**
- Body tối đa 100KB (truncate nếu lớn hơn)
- Chỉ đọc response body cho text-based content types (json, text, xml, html, css, form-urlencoded)
- Binary content → ghi `[Binary: content-type]`

### 4.4 Region Selector (`content/region-selector.js`)

**Vai trò:** Overlay chọn vùng crop kiểu macOS Cmd+Shift+5.

- Mặc định: 80% viewport, căn giữa
- Có 4 corner handles + 4 edge handles để resize
- Drag frame để di chuyển
- Hiển thị kích thước (width × height)
- Min size: 80px

**Message API:**
- `GET_REGION_COORDS` → trả về `{ x, y, w, h, viewportW, viewportH }`
- `REMOVE_REGION_OVERLAY` → xóa overlay
- `SHOW_REGION_OVERLAY` → hiện lại overlay

### 4.5 Offscreen Document (`offscreen/offscreen.js`)

**Vai trò:** Host cho MediaRecorder API (MV3 không cho phép dùng MediaRecorder trong Service Worker).

**Flow:**
1. Service Worker tạo offscreen document
2. Gửi `OFFSCREEN_START_VIDEO` với streamId
3. Offscreen dùng `navigator.mediaDevices.getUserMedia` với `chromeMediaSource: "tab"`
4. Tạo MediaRecorder (VP9 nếu hỗ trợ, fallback WebM)
5. Ghi data mỗi 1 giây
6. Khi nhận `OFFSCREEN_STOP_VIDEO`:
   - Dừng MediaRecorder
   - Tạo Blob từ chunks
   - Lưu vào IndexedDB qua VideoStore
   - Trả về metadata (size, mimeType)

**Cấu hình video:**
- Codec: VP9 (ưu tiên) hoặc VP8
- Bitrate: 2.5 Mbps
- Format: WebM
- Chunk interval: 1 giây

### 4.6 Recorder Popup (`pages/recorder.js`)

**Vai trò:** Giao diện popup khi click icon extension.

**Flow:**
1. Kiểm tra onboarding → redirect nếu chưa setup
2. Load settings từ Service Worker
3. Lấy thông tin tab hiện tại
4. Kiểm tra trạng thái recording
5. Nếu đang recording → hiện timer + stats

**Settings:**
- `captureVideo` — Bật/tắt quay video (mặc định: bật)
- `captureApi` — Bật/tắt log network (mặc định: bật)
- Folder auto-save — Hiển thị thư mục đã chọn
- Re-run Setup — Chạy lại onboarding

### 4.7 Report Page (`pages/report.js`)

**Vai trò:** Trang xem báo cáo chi tiết — đây là module lớn nhất.

**Tabs:**
- **Network:** Bảng network requests với filter theo type (Fetch/XHR, Doc, CSS, JS, Font, Img, Media, Socket, Wasm), search, errors only. Click row → xem chi tiết (headers, body, response). Copy as cURL.
- **Steps:** Timeline các bước thao tác, copy to clipboard
- **Environment:** Thông tin browser, OS, screen, viewport, CPU, memory, network, locale
- **Export:** Save to Folder, HTML, Markdown, JSON, ZIP

**Sidebar:** Danh sách recording history — rename, delete, click để xem.

### 4.8 Step Generator (`shared/step-generator.js`)

**Vai trò:** Chuyển mảng actions thô thành các bước test dễ đọc.

**Input:** `actions[]` — mảng DOM events từ recording
**Output:** `steps[]` — mảng bước test có description

**Ví dụ chuyển đổi:**
```
click + element.label="Đăng nhập" → 'Nhấp "Đăng nhập"'
input + element.label="Email"     → 'Nhập "user@example.com" vào Email'
keypress + key="Enter"            → 'Nhấn Enter'
scroll + direction="down"         → 'Cuộn xuống'
navigation + url="..."            → 'Điều hướng đến: ...'
```

**Export formats:**
- `stepsToText()` — Plain text
- `stepsToMarkdown()` — Markdown với metadata
- `stepsToHtml()` — Standalone HTML report

### 4.9 Video Store (`shared/video-store.js`)

**Vai trò:** IndexedDB wrapper cho lưu trữ video blobs.

**Database:** `PostmortemVideos` (version 2)
**Stores:** `videos` (keyPath: sessionId), `config`

**API:**
```javascript
VideoStore.saveVideo(sessionId, blob, mimeType)  // Lưu video
VideoStore.getVideo(sessionId)                     // Lấy video
VideoStore.deleteVideo(sessionId)                  // Xóa video
VideoStore.hasVideo(sessionId)                     // Kiểm tra tồn tại
```

**Auto-migration:** Tự động migrate từ `InvivCordVideos` → `PostmortemVideos` khi mở DB lần đầu.

### 4.10 File Store (`shared/file-store.js`)

**Vai trò:** Wrapper cho File System Access API — lưu session files vào thư mục trên máy.

**Database:** `PostmortemFileStore` (version 1) — lưu DirectoryHandle

**Cấu trúc thư mục:**
```
📁 [Thư mục user chọn]/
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
FileStore.pickDirectory()              // Onboarding: user chọn thư mục
FileStore.hasDirectory()               // Kiểm tra đã setup chưa
FileStore.getDirectoryName()           // Lấy tên thư mục (hiển thị)
FileStore.saveSession({...})           // Lưu video + report + json
FileStore.loadVideo(folderName)        // Load video blob
FileStore.loadSessionJson(folderName)  // Load session data
FileStore.listSessions()              // Liệt kê tất cả session folders
FileStore.deleteSession(folderName)    // Xóa session folder
FileStore.renameSession(old, new)      // Đổi tên (copy + delete)
FileStore.scanAllSessions()            // Scan tất cả folders, đọc metadata
FileStore.checkPermission()            // Kiểm tra quyền truy cập
FileStore.requestPermission()          // Yêu cầu quyền (cần user gesture)
```

**Auto-migration:** Tự động migrate từ `InvivCordFileStore` → `PostmortemFileStore`.

---

## 5. Hệ Thống Message

Extension giao tiếp giữa các thành phần qua `chrome.runtime.sendMessage` và `chrome.tabs.sendMessage`.

### Message Types

| Message | Từ → Đến | Mô tả |
|---------|-----------|--------|
| `START_RECORDING` | Popup → SW | Bắt đầu recording (tabId, streamId) |
| `STOP_RECORDING` | Popup → SW | Dừng recording |
| `GET_STATUS` | Popup → SW | Lấy trạng thái recording |
| `DOM_EVENT` | Content → SW | Gửi DOM event (click, input, ...) |
| `GET_HISTORY` | Report → SW | Lấy danh sách recordings |
| `GET_SESSION` | Report → SW | Lấy session data theo ID |
| `DELETE_SESSION` | Report → SW | Xóa session |
| `SAVE_SESSION` | Report → SW | Lưu session |
| `GET_SETTINGS` | Popup → SW | Lấy settings |
| `UPDATE_SETTINGS` | Popup → SW | Cập nhật settings |
| `GET_NETWORK_DATA` | SW → Content | Lấy network buffer từ content script |
| `CLEAR_NETWORK_DATA` | SW → Content | Xóa network buffer |
| `GET_ENVIRONMENT` | SW → Content | Lấy thông tin môi trường |
| `OFFSCREEN_START_VIDEO` | SW → Offscreen | Bắt đầu quay video |
| `OFFSCREEN_STOP_VIDEO` | SW → Offscreen | Dừng quay video |
| `GET_REGION_COORDS` | Popup → Content | Lấy tọa độ vùng crop |
| `REMOVE_REGION_OVERLAY` | Popup → Content | Xóa overlay crop |
| `SHOW_REGION_OVERLAY` | Popup → Content | Hiện overlay crop |

### Window Messages (MAIN world ↔ Content Script)

| Message `_ic` | Mô tả |
|----------------|--------|
| `method` | Network interceptor gửi method + URL |
| `detail` | Network interceptor gửi đầy đủ request/response detail |

---

## 6. Lưu Trữ Dữ Liệu

### 6.1 chrome.storage.local

| Key | Dữ liệu | Giới hạn |
|-----|----------|----------|
| `recordings` | Mảng metadata các sessions (id, title, url, duration, ...) | Tối đa 50 entries |
| `session_{id}` | Dữ liệu đầy đủ của 1 session (actions, apiRequests, environment) | — |
| `settings` | Cài đặt user (captureVideo, captureApi, videoFolder) | — |

### 6.2 IndexedDB

| Database | Store | Dữ liệu |
|----------|-------|----------|
| `PostmortemVideos` | `videos` | Video blobs (keyPath: sessionId) |
| `PostmortemVideos` | `config` | Cấu hình video store |
| `PostmortemFileStore` | `handles` | DirectoryHandle cho File System Access |

### 6.3 File System Access API

```
📁 User-chosen directory/
└── session-YYYY-MM-DDTHH-MM-SS/
    ├── video.webm          # Video recording
    ├── report.html         # Standalone HTML report
    └── session.json        # Full session data + metadata
```

---

## 7. Cài Đặt & Phát Triển

### 7.1 Yêu Cầu

- **Chrome** phiên bản 86+ (cần File System Access API)
- **Developer mode** bật trong chrome://extensions

### 7.2 Cài Đặt Development

```bash
# Clone repo
git clone <repo-url>
cd inviv_cord

# Không cần npm install — extension chạy trực tiếp
# Load extension:
# 1. Mở chrome://extensions
# 2. Bật Developer mode
# 3. Click "Load unpacked"
# 4. Chọn thư mục extension/
```

### 7.3 Build cho Distribution

```bash
npm run zip
# Tạo file postmortem-extension.zip sẵn sàng upload Chrome Web Store
```

### 7.4 Debug

**Service Worker:**
- chrome://extensions → Postmortem → "Service worker" link → DevTools

**Content Script:**
- Mở DevTools trên tab đang record → Console → filter `[Postmortem]`

**Offscreen Document:**
- chrome://extensions → Postmortem → "offscreen.html" link (khi đang record)

**Popup:**
- Right-click icon extension → "Inspect popup"

**Report Page:**
- Mở DevTools bình thường trên tab report

### 7.5 Quy Ước Code

- **Không dùng bundler** — Tất cả JS chạy trực tiếp, dùng ES modules cho report page
- **IIFE pattern** — Content scripts và shared modules dùng IIFE để tránh xung đột
- **Global exposure** — Shared modules expose API qua `globalThis` / `self` / `window`
- **Console logging** — Prefix `[SW]`, `[Postmortem]`, `[Offscreen]`, `[Recorder]`, `[Report]`
- **Error handling** — Luôn try-catch, log warning, không crash extension

---

## 8. Hướng Dẫn Đóng Góp

### 8.1 Thêm Event Type Mới

1. **Content Script** (`content/content-script.js`):
   - Thêm event listener trong IIFE "DOM Event Capture"
   - Gọi `sendEvent({ eventType: "your_type", ... })`

2. **Step Generator** (`shared/step-generator.js`):
   - Thêm case trong `generateSteps()` switch
   - Tạo hàm `generateYourTypeDescription(action)`

### 8.2 Thêm Export Format Mới

1. **Report Page** (`pages/report.html`):
   - Thêm button trong Export tab

2. **Report JS** (`pages/report.js`):
   - Thêm event listener cho button
   - Implement export function

### 8.3 Thêm Network Detail Mới

1. **Network Interceptor** (`content/network-interceptor.js`):
   - Thêm field vào `detail` message

2. **Content Script** (`content/content-script.js`):
   - Xử lý field mới trong `processNetworkEntry()`

3. **Report Page** (`pages/report.js`):
   - Hiển thị field mới trong network detail panel

### 8.4 Thêm Tab Mới Trong Report

1. Thêm button tab trong `report.html` (`.main-tabs`)
2. Thêm panel content (`.main-tab-panel[data-tab="your-tab"]`)
3. Tab switching đã được xử lý tự động bởi JS

---

## 9. Xử Lý Sự Cố

### Video không quay được

- **Nguyên nhân:** Chrome yêu cầu permission mỗi lần quay
- **Giải pháp:** Đảm bảo click "Allow" khi Chrome hỏi permission
- **Fallback:** Recording vẫn hoạt động không có video (chỉ DOM + network)

### Network requests thiếu method

- **Nguyên nhân:** Network interceptor chưa kịp gửi method trước khi PerformanceObserver bắt entry
- **Giải pháp:** Hệ thống merge sẽ bổ sung method từ webRequest API

### Extension bị "Service worker inactive"

- **Nguyên nhân:** Chrome tự tắt SW sau 30s không hoạt động
- **Giải pháp:** Keep-alive interval 20s đã được implement trong `startRecording()`

### File System Access bị mất quyền

- **Nguyên nhân:** Sau khi restart Chrome, quyền truy cập thư mục cần được cấp lại
- **Giải pháp:** Extension tự detect và yêu cầu permission khi cần (cần user gesture)

### Dữ liệu từ "Inviv Cord" cũ

- **Giải pháp:** Auto-migration chạy tự động khi mở VideoStore hoặc FileStore lần đầu
- Database cũ (`InvivCordVideos`, `InvivCordFileStore`) sẽ được migrate và xóa

---

## Permissions Giải Thích

| Permission | Lý do |
|------------|-------|
| `storage` | Lưu recording history và settings |
| `tabs` / `activeTab` | Lấy thông tin tab hiện tại |
| `scripting` | Inject content script vào tab |
| `downloads` | Export file báo cáo |
| `webRequest` | Log network requests (method, status, timing) |
| `tabCapture` | Quay video nội dung tab |
| `offscreen` | Host MediaRecorder (yêu cầu MV3) |
| `<all_urls>` | Bắt events trên mọi website |

---

*Tài liệu này được tạo dựa trên source code version 1.0.0 của Postmortem Extension.*
