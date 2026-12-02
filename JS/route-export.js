/* FILE PURPOSE: Controls the dedicated saved-activity transparent PNG export page. */
import { getCurrentUser, getUserData } from "./storage.js";
import { initTheme } from "./theme.js";
import { renderRoutePNG, downloadRoutePNG } from "./route-png-renderer.js";

initTheme();

const status = document.getElementById("route-export-status");
const canvas = document.getElementById("route-export-canvas");
const downloadButton = document.getElementById("download-route-png");
const regenerateButton = document.getElementById("regenerate-route-png");
const activityId = new URLSearchParams(window.location.search).get("activity");
let currentActivity = null;
let currentCanvas = null;

function setStatus(message, kind = "info") {
  status.textContent = message;
  status.dataset.kind = kind;
}

function formatDuration(milliseconds) {
  const duration = Number(milliseconds);
  const totalSeconds = Number.isFinite(duration)
    ? Math.max(0, Math.floor(duration / 1000))
    : 0;
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours) return `${hours}h ${minutes}m`;
  return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
}

function formatDistance(meters) {
  const km = Number(meters) / 1000;
  return `${km.toFixed(2)} km`;
}

function showActivityDetails(activity) {
  document.getElementById("route-export-distance").textContent = formatDistance(
    activity.distanceMeters,
  );
  document.getElementById("route-export-time").textContent = formatDuration(
    activity.durationMs,
  );
  document.getElementById("route-export-points").textContent =
    `${activity.points.length} GPS points`;
  document.getElementById("route-export-date").textContent = activity.finishedAt
    ? new Date(activity.finishedAt).toLocaleString()
    : "Saved activity";
  const steps = Number(activity.steps ?? activity.stepCount);
  const stepCard = document.getElementById("route-export-steps-card");
  if (Number.isFinite(steps) && steps > 0) {
    stepCard.hidden = false;
    document.getElementById("route-export-steps").textContent =
      Math.round(steps).toLocaleString();
  } else {
    stepCard.hidden = true;
  }
}

function getThemeLogoPath() {
  const theme = document.documentElement.dataset.theme || "light";
  // Match the existing app theme.js mapping: dark-green logo on light theme,
  // bright-green logo on dark theme.
  return theme === "dark"
    ? "../assets/logo/exerfit-logo-light.png"
    : "../assets/logo/exerfit-logo-dark.png";
}

async function renderPreview() {
  if (!currentActivity) return;
  setStatus("Preparing your transparent route image…");
  downloadButton.disabled = true;
  regenerateButton.disabled = true;
  try {
    currentCanvas = await renderRoutePNG(currentActivity, {
      logoSrc: getThemeLogoPath(),
      routeColor: "#20D879",
    });
    const previewContext = canvas.getContext("2d", { alpha: true });
    canvas.width = currentCanvas.width;
    canvas.height = currentCanvas.height;
    previewContext.clearRect(0, 0, canvas.width, canvas.height);
    previewContext.drawImage(currentCanvas, 0, 0);
    downloadButton.disabled = false;
    regenerateButton.disabled = false;
    setStatus(
      "Transparent PNG preview is ready. The checkerboard is only a preview aid; it is not part of the downloaded image.",
      "success",
    );
  } catch (error) {
    console.error("Route PNG generation failed:", error);
    setStatus(error.message || "Could not generate the route PNG.", "error");
    downloadButton.disabled = true;
    regenerateButton.disabled = false;
  }
}

function loadActivity() {
  if (!getCurrentUser()) {
    window.location.replace("login.html");
    return;
  }
  if (!activityId) {
    setStatus(
      "No activity was selected. Open this page from a saved GPS activity in History.",
      "error",
    );
    downloadButton.disabled = true;
    regenerateButton.disabled = true;
    return;
  }
  const data = getUserData();
  currentActivity =
    data.activities.find((activity) => activity.id === activityId) || null;
  if (!currentActivity) {
    setStatus(
      "This activity could not be found in the current account. It may have been deleted or belong to another account.",
      "error",
    );
    downloadButton.disabled = true;
    regenerateButton.disabled = true;
    return;
  }
  if (
    !Array.isArray(currentActivity.points) ||
    currentActivity.points.length < 2
  ) {
    setStatus(
      "This saved activity does not contain enough GPS points to draw a route.",
      "error",
    );
    downloadButton.disabled = true;
    regenerateButton.disabled = true;
    return;
  }
  showActivityDetails(currentActivity);
  renderPreview();
}

downloadButton.addEventListener("click", async () => {
  if (!currentCanvas || !currentActivity) return;
  downloadButton.disabled = true;
  setStatus("Creating your PNG download…");
  try {
    const date = new Date(
      currentActivity.finishedAt || currentActivity.startedAt || Date.now(),
    )
      .toISOString()
      .slice(0, 10);
    const type = String(currentActivity.type || "activity")
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "-");
    await downloadRoutePNG(currentCanvas, `exerfit-${type}-${date}.png`);
    setStatus(
      "Your transparent ExerFit route PNG has been downloaded.",
      "success",
    );
  } catch (error) {
    setStatus(error.message || "The PNG could not be downloaded.", "error");
  } finally {
    downloadButton.disabled = false;
  }
});

regenerateButton.addEventListener("click", renderPreview);
window.addEventListener("exerfit:theme-changed", renderPreview);
loadActivity();
