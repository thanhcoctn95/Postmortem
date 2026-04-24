// ─── Onboarding Wizard Script ───────────────────────────────
// 2-step flow: 1) Pick folder  2) Done!

let currentStep = 1;

// ─── DOM ────────────────────────────────────────────────────

const steps = {
	1: document.getElementById("step-1"),
	done: document.getElementById("step-done"),
};

const previewFolder = document.getElementById("preview-folder");
const previewFolderDone = document.getElementById("preview-folder-done");
const folderError = document.getElementById("folder-error");

// ─── Init ───────────────────────────────────────────────────

async function init() {
	// Check if already completed — redirect to recorder
	const completed = await OnboardingStore.isCompleted();
	if (completed) {
		// Also check that directory handle still exists
		const hasDir = await FileStore.hasDirectory();
		if (hasDir) {
			window.location.href = "recorder.html";
			return;
		}
		// Directory handle lost — need to re-onboard
		await OnboardingStore.reset();
	}

	setupListeners();
}

function setupListeners() {
	document
		.getElementById("btn-pick-folder")
		.addEventListener("click", pickFolder);

	document
		.getElementById("btn-done")
		.addEventListener("click", finishAndOpenRecorder);
}

// ─── Navigation ─────────────────────────────────────────────

function goToStep(step) {
	for (const s of Object.values(steps)) {
		s.classList.add("hidden");
	}

	const target = steps[step] || steps.done;
	target.classList.remove("hidden");

	// Update dots
	document.querySelectorAll(".step-dot").forEach((dot) => {
		const dotStep = Number.parseInt(dot.dataset.step);
		dot.classList.remove("active", "done");
		if (step === "done" || dotStep < step) {
			dot.classList.add("done");
		} else if (dotStep === step) {
			dot.classList.add("active");
		}
	});

	currentStep = step;
}

// ─── Step 1: Pick Folder ────────────────────────────────────

async function pickFolder() {
	folderError.classList.add("hidden");

	try {
		const result = await FileStore.pickDirectory();
		const dirName = result.name;

		// Update preview
		previewFolder.textContent = `📁 ${dirName}/session-…/`;
		previewFolderDone.textContent = `📁 ${dirName}`;

		// Complete onboarding
		await OnboardingStore.complete();

		goToStep("done");
	} catch (err) {
		if (err.name === "AbortError") {
			// User cancelled the picker — do nothing
			return;
		}
		console.error("[Onboarding] pickFolder error:", err);
		const errorEl = folderError.querySelector("p");
		if (errorEl) {
			errorEl.textContent = `Lỗi: ${err.message}. Vui lòng thử lại.`;
		}
		folderError.classList.remove("hidden");
	}
}

// ─── Finish ─────────────────────────────────────────────────

function finishAndOpenRecorder() {
	window.location.href = "recorder.html";
}

// ─── Start ──────────────────────────────────────────────────

init().catch(console.error);
