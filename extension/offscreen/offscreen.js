/**
 * Offscreen document for video recording.
 * Receives stream ID from service worker, records tab video,
 * and saves recorded blob temporarily to IndexedDB (via VideoStore).
 * Video is cleaned from IndexedDB after ZIP download completes.
 */

let mediaRecorder = null;
let recordedChunks = [];
let currentSessionId = null;

console.log("[Offscreen] Loaded");

// Listen for messages from service worker
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
	switch (message.type) {
		case "OFFSCREEN_START_VIDEO":
			currentSessionId = message.sessionId;
			startRecording(message.streamId)
				.then(() => sendResponse({ success: true }))
				.catch((err) => sendResponse({ success: false, error: err.message }));
			return true; // async response

		case "OFFSCREEN_STOP_VIDEO":
			stopRecording()
				.then((result) => sendResponse(result))
				.catch((err) => sendResponse({ success: false, error: err.message }));
			return true; // async response
	}
});

async function startRecording(streamId) {
	console.log("[Offscreen] Starting video recording with stream ID:", streamId);

	// Get media stream from the stream ID
	const media = await navigator.mediaDevices.getUserMedia({
		audio: {
			mandatory: {
				chromeMediaSource: "tab",
				chromeMediaSourceId: streamId,
			},
		},
		video: {
			mandatory: {
				chromeMediaSource: "tab",
				chromeMediaSourceId: streamId,
			},
		},
	});

	// Configure MediaRecorder
	const mimeType = MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
		? "video/webm;codecs=vp9"
		: "video/webm";

	recordedChunks = [];
	mediaRecorder = new MediaRecorder(media, {
		mimeType,
		videoBitsPerSecond: 2_500_000,
	});

	mediaRecorder.ondataavailable = (event) => {
		if (event.data && event.data.size > 0) {
			recordedChunks.push(event.data);
		}
	};

	mediaRecorder.onerror = (event) => {
		console.error("[Offscreen] MediaRecorder error:", event.error);
	};

	mediaRecorder.start(1000); // Collect data every second
	console.log("[Offscreen] Recording started, mimeType:", mimeType);
}

async function stopRecording() {
	console.log("[Offscreen] Stopping video recording...");

	if (!mediaRecorder || mediaRecorder.state === "inactive") {
		console.warn("[Offscreen] No active recording to stop");
		return { success: false, error: "No active recording" };
	}

	return new Promise((resolve) => {
		mediaRecorder.onstop = async () => {
			console.log(
				"[Offscreen] MediaRecorder stopped, chunks:",
				recordedChunks.length,
			);

			if (recordedChunks.length === 0) {
				resolve({ success: false, error: "No video data recorded" });
				return;
			}

			try {
				const mimeType = mediaRecorder.mimeType;
				const blob = new Blob(recordedChunks, { type: mimeType });
				const blobSize = blob.size;
				console.log("[Offscreen] Video blob size:", blobSize);

				// Save blob temporarily to IndexedDB (cleaned up after ZIP download)
				const sessionId = currentSessionId || "unknown";
				await VideoStore.saveVideo(sessionId, blob, mimeType);
				console.log(
					"[Offscreen] Video saved to IndexedDB, session:",
					sessionId,
				);

				// Stop all media tracks
				if (mediaRecorder.stream) {
					mediaRecorder.stream.getTracks().forEach((track) => track.stop());
				}

				mediaRecorder = null;
				recordedChunks = [];

				// Send back just metadata (no blob transfer!)
				resolve({
					success: true,
					hasVideo: true,
					mimeType,
					size: blobSize,
				});
			} catch (err) {
				console.error("[Offscreen] Error processing video:", err);
				resolve({ success: false, error: err.message });
			}
		};

		mediaRecorder.stop();
	});
}
