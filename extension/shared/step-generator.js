// ─── Step Generator ───────────────────────────────────────
// Converts recorded actions into human-readable test steps

import { escapeHtml, formatDuration } from "./utils.js";

/**
 * Generate steps from recorded actions
 * @param {Array} actions - Array of action objects
 * @returns {Array} Array of step objects
 */
export function generateSteps(actions) {
	if (!actions || actions.length === 0) return [];

	const steps = [];
	let stepNumber = 1;

	for (const action of actions) {
		const step = {
			number: stepNumber++,
			type: action.type,
			time: formatDuration((action.relativeTime || 0) / 1000),
			timestamp: action.timestamp,
			element: action.element || null,
			screenshot: action.screenshot || null,
		};

		// Generate description based on action type
		switch (action.type) {
			case "click":
				step.description = generateClickDescription(action);
				break;
			case "typed":
				step.description = generateTypedDescription(action);
				break;
			case "keypress":
				step.description = generateKeypressDescription(action);
				break;
			case "scroll":
				step.description = generateScrollDescription(action);
				break;
			case "navigation":
				step.description = `Điều hướng đến: ${action.url || "trang"}`;
				break;
			case "pageload":
				step.description = `Trang đã tải: ${action.pageTitle || action.pageUrl || "trang"}`;
				break;
			default:
				step.description = `Hành động: ${action.type}`;
		}

		steps.push(step);
	}

	return steps;
}

function generateClickDescription(action) {
	const el = action.element;
	if (!el) {
		return `Nhấp tại (${action.x}, ${action.y})`;
	}

	// Use label if available
	if (el.label) {
		const context = el.context ? ` trong ${el.context}` : "";
		return `Nhấp "${el.label}"${context}`;
	}

	// Fallback to selector
	if (el.selector) {
		return `Nhấp ${el.selector}`;
	}

	return `Nhấp ${el.tag || "phần tử"}`;
}

function generateTypedDescription(action) {
	const el = action.element;
	const text = action.text || "";
	const truncatedText = text.length > 50 ? text.substring(0, 50) + "..." : text;

	if (el && el.label) {
		return `Nhập "${truncatedText}" vào ${el.label}`;
	}

	if (el && el.selector) {
		return `Nhập "${truncatedText}" vào ${el.selector}`;
	}

	return `Nhập "${truncatedText}"`;
}

function generateKeypressDescription(action) {
	const modifiers = [];
	if (action.ctrlKey) modifiers.push("Ctrl");
	if (action.altKey) modifiers.push("Alt");
	if (action.metaKey) modifiers.push("Cmd");
	if (action.shiftKey) modifiers.push("Shift");

	const keyCombo = [...modifiers, action.key].join("+");
	return `Nhấn ${keyCombo}`;
}

function generateScrollDescription(action) {
	const directionMap = {
		up: "lên",
		down: "xuống",
		left: "trái",
		right: "phải",
	};
	const direction = action.direction || "down";
	return `Cuộn ${directionMap[direction] || direction}`;
}

/**
 * Convert steps to plain text
 * @param {Array} steps
 * @returns {string}
 */
export function stepsToText(steps) {
	return steps
		.map((s) => `${s.number}. ${s.description} (${s.time})`)
		.join("\n");
}

/**
 * Convert steps to markdown
 * @param {Array} steps
 * @param {Object} metadata
 * @returns {string}
 */
export function stepsToMarkdown(steps, metadata = {}) {
	let md = "# Báo Cáo Ghi Nhận Kiểm Thử\n\n";

	if (metadata.date) {
		md += `**Ngày:** ${metadata.date}\n`;
	}
	if (metadata.duration) {
		md += `**Thời lượng:** ${metadata.duration}\n`;
	}
	if (metadata.url) {
		md += `**URL:** ${metadata.url}\n`;
	}
	md += "\n## Các Bước\n\n";

	for (const step of steps) {
		md += `${step.number}. **${step.description}** _(${step.time})_\n`;
		if (step.element && step.element.selector) {
			md += `   - Bộ chọn: \`${step.element.selector}\`\n`;
		}
	}

	return md;
}

/**
 * Convert steps to HTML report
 * @param {Array} steps
 * @param {Object} metadata
 * @returns {string}
 */
export function stepsToHtml(steps, metadata = {}) {
	let html = `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Báo Cáo Ghi Nhận Kiểm Thử</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 900px; margin: 0 auto; padding: 20px; }
    h1 { color: #333; border-bottom: 2px solid #4f46e5; padding-bottom: 10px; }
    .metadata { background: #f3f4f6; padding: 15px; border-radius: 8px; margin-bottom: 20px; }
    .metadata p { margin: 5px 0; }
    .steps { list-style: none; padding: 0; }
    .step { background: #fff; border: 1px solid #e5e7eb; border-radius: 8px; padding: 15px; margin-bottom: 10px; }
    .step-number { display: inline-block; background: #4f46e5; color: white; width: 28px; height: 28px; border-radius: 50%; text-align: center; line-height: 28px; margin-right: 10px; font-weight: bold; }
    .step-time { color: #6b7280; font-size: 0.875rem; margin-left: 10px; }
    .step-selector { font-family: monospace; font-size: 0.75rem; color: #6b7280; margin-top: 5px; }
    .api-table { width: 100%; border-collapse: collapse; margin-top: 20px; }
    .api-table th, .api-table td { padding: 10px; text-align: left; border-bottom: 1px solid #e5e7eb; }
    .api-table th { background: #f9fafb; }
    .status-2xx { color: #10b981; }
    .status-4xx { color: #f59e0b; }
    .status-5xx { color: #ef4444; }
  </style>
</head>
<body>
  <h1>Báo Cáo Ghi Nhận Kiểm Thử</h1>
  <div class="metadata">
`;

	if (metadata.date)
		html += `    <p><strong>Ngày:</strong> ${escapeHtml(metadata.date)}</p>\n`;
	if (metadata.duration)
		html += `    <p><strong>Thời lượng:</strong> ${escapeHtml(metadata.duration)}</p>\n`;
	if (metadata.url)
		html += `    <p><strong>URL:</strong> ${escapeHtml(metadata.url)}</p>\n`;

	html += `  </div>
  <h2>Các Bước</h2>
  <ol class="steps">
`;

	for (const step of steps) {
		html += `    <li class="step">
      <span class="step-number">${step.number}</span>
      <span class="step-description">${escapeHtml(step.description)}</span>
      <span class="step-time">${escapeHtml(step.time)}</span>
`;
		if (step.element && step.element.selector) {
			html += `      <div class="step-selector">Bộ chọn: ${escapeHtml(step.element.selector)}</div>\n`;
		}
		html += `    </li>\n`;
	}

	html += `  </ol>
</body>
</html>`;

	return html;
}
