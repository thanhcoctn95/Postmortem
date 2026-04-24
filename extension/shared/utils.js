// ─── Shared Utilities ─────────────────────────────────────

/**
 * Format duration in seconds to human readable string
 * @param {number} seconds
 * @returns {string}
 */
export function formatDuration(seconds) {
	const mins = Math.floor(seconds / 60);
	const secs = Math.floor(seconds % 60);
	return `${mins}:${secs.toString().padStart(2, "0")}`;
}

/**
 * Format file size in bytes to human readable string
 * @param {number} bytes
 * @returns {string}
 */
export function formatFileSize(bytes) {
	if (bytes === 0) return "0 B";
	const k = 1024;
	const sizes = ["B", "KB", "MB", "GB"];
	const i = Math.floor(Math.log(bytes) / Math.log(k));
	return parseFloat((bytes / k ** i).toFixed(1)) + " " + sizes[i];
}

/**
 * Generate unique ID
 * @returns {string}
 */
export function generateId() {
	return Date.now().toString(36) + Math.random().toString(36).substring(2, 9);
}

/**
 * Escape HTML special characters
 * @param {string} str
 * @returns {string}
 */
export function escapeHtml(str) {
	if (!str) return "";
	return str
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#039;");
}

/**
 * Get timestamp string for filenames
 * @returns {string}
 */
export function getTimestamp() {
	const now = new Date();
	return now.toISOString().replace(/[:.]/g, "-").substring(0, 19);
}

/**
 * Truncate string to max length
 * @param {string} str
 * @param {number} maxLength
 * @returns {string}
 */
export function truncate(str, maxLength = 100) {
	if (!str || str.length <= maxLength) return str;
	return str.substring(0, maxLength) + "...";
}
