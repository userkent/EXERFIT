/* FILE PURPOSE: Builds and controls the outdoor GPS activity recording panel. */
/* =========================================================
   FILE: activity.js
   PURPOSE: Controls the outdoor Activity floating panel. The GPS logic
   itself lives in gps-tracker.js; this file updates the interface,
   keeps actual track points, and stores completed activity records.
========================================================= */
import GPSTracker from "./gps-tracker.js";
import { getUserData, saveUserData, createId } from "./storage.js";
import {
  drawRecordedTrack,
  locateOnMap,
  followUserOnMap,
  refreshDataLayers,
  clearRecordedTrack,
  clearPlannedRoute,
} from "./map.js";
import {
  startNavigation,
  stopNavigation,
  updateNavigation,
  getActiveNavigation,
  isNavigationUsingExternalGPS,
  refreshNavigationGuidance,
} from "./navigation.js";
import {
  showToast,
  openModal,
  formatDistance,
  formatDuration,
  escapeHTML,
  refreshIcons,
} from "./ui.js";

let tracker = null;
let selectedType = "walking";
let followLocation = true;
let displayTimer = null;
let navigationListenerAttached = false;
let gpsStatusMessage = "";

const typeLabel = (value) =>
  ({
    walking: "Walking",
    running: "Running",
    cycling: "Cycling",
    hiking: "Hiking",
  })[value] || "Walking";
function metric(value) {
  return Number.isFinite(value) ? value : 0;
}

// Convert one completed Activity record into a compact Saved Routes record.
// GPS timestamps and sensor details stay in History; the route library keeps
// only the coordinates and summary values needed to view the traveled path.
export function createRecordedRouteFromActivity(activity, routeName) {
  const points = Array.isArray(activity?.points) ? activity.points : [];
  if (points.length < 2)
    throw new Error("A recorded route needs at least two valid GPS points.");
  const routeCoordinates = points.map((point) => [
    Number(point.lon),
    Number(point.lat),
  ]);
  if (
    routeCoordinates.some(
      ([lon, lat]) =>
        !Number.isFinite(lon) ||
        !Number.isFinite(lat) ||
        Math.abs(lon) > 180 ||
        Math.abs(lat) > 90,
    )
  )
    throw new Error("The recorded GPS coordinates are invalid.");

  const firstPoint = points[0];
  const lastPoint = points[points.length - 1];
  return {
    id: createId("route"),
    routeType: "recorded",
    sourceActivityId: activity.id,
    name: String(routeName || "Recorded route").trim().slice(0, 60),
    mode: activity.type || "walking",
    distanceMeters: Number(activity.distanceMeters) || 0,
    durationSeconds: Math.round((Number(activity.durationMs) || 0) / 1000),
    geometrySegments: [routeCoordinates],
    start: {
      lat: Number(firstPoint.lat),
      lon: Number(firstPoint.lon),
      name: "Recorded start",
    },
    destination: {
      lat: Number(lastPoint.lat),
      lon: Number(lastPoint.lon),
      name: "Recorded finish",
    },
    createdAt: activity.finishedAt || new Date().toISOString(),
    startedAt: activity.startedAt || null,
    finishedAt: activity.finishedAt || null,
    pointCount: points.length,
  };
}

export function saveCompletedActivityAndRoute(activity, routeName) {
  const recordedRoute = createRecordedRouteFromActivity(activity, routeName);
  const data = getUserData();
  data.activities ||= [];
  data.routes ||= [];
  data.activities.unshift(activity);
  data.routes.unshift(recordedRoute);
  // One storage write keeps the History entry and Saved Routes copy together.
  return {
    saved: saveUserData(data),
    route: recordedRoute,
  };
}

export function getActivityPanelMarkup() {
  const active = Boolean(tracker?.isRecording);
  const paused = Boolean(tracker?.isPaused);
  const snapshot = tracker?.getSnapshot() || {
    distanceMeters: 0,
    elapsedMs: 0,
    currentSpeed: 0,
    averageSpeed: 0,
    paceMinutes: null,
    points: [],
  };
  const statusText = active
    ? paused
      ? "Paused"
      : "Recording"
    : "Ready to record";
  const statusClass = active ? (paused ? "paused" : "recording") : "";
  return `
    <p class="panel-intro">Record a real GPS track while you walk, run, cycle, or hike. Keep this page open while tracking.</p>
    <div class="form-field"><label for="activity-type">Activity type</label><select id="activity-type" ${active ? "disabled" : ""}><option value="walking" ${selectedType === "walking" ? "selected" : ""}>Walking</option><option value="running" ${selectedType === "running" ? "selected" : ""}>Running</option><option value="cycling" ${selectedType === "cycling" ? "selected" : ""}>Cycling</option><option value="hiking" ${selectedType === "hiking" ? "selected" : ""}>Hiking</option></select></div>
    <div class="form-inline" style="justify-content:space-between;margin:3px 0 12px"><span class="recording-status ${statusClass}" id="recording-status"><span class="status-dot"></span><span id="recording-status-text">${statusText}</span></span><label class="toggle-row" style="padding:0;gap:7px"><span style="font-size:9px;color:#748278">Follow me</span><input type="checkbox" id="follow-location" ${followLocation ? "checked" : ""}><span class="toggle-switch"></span></label></div>
    <div class="metric-grid">
      <div class="metric-card"><small>Distance traveled</small><strong id="activity-distance">${formatDistance(snapshot.distanceMeters)}</strong><span>Actual GPS distance</span></div>
      <div class="metric-card"><small>Elapsed time</small><strong id="activity-duration">${formatDuration(snapshot.elapsedMs)}</strong><span>Active recording time</span></div>
      <div class="metric-card"><small>Current speed</small><strong id="activity-speed">${(metric(snapshot.currentSpeed) * 3.6).toFixed(1)}</strong><span>km/h</span></div>
      <div class="metric-card"><small>Average pace</small><strong id="activity-pace">${snapshot.paceMinutes ? `${Math.floor(snapshot.paceMinutes)}:${String(Math.round((snapshot.paceMinutes % 1) * 60)).padStart(2, "0")}` : "—"}</strong><span>min/km</span></div>
    </div>
    <div class="activity-controls">
      <button class="button button-primary" id="activity-start" type="button" ${active ? "disabled" : ""}><i data-lucide="activity"></i> Start Live GPS Tracking</button>
      <button class="button button-secondary" id="activity-pause" type="button" ${!active || paused ? "disabled" : ""}><i data-lucide="pause"></i> Pause</button>
      <button class="button button-secondary" id="activity-resume" type="button" ${!active || !paused ? "disabled" : ""}><i data-lucide="play"></i> Resume</button>
      <button class="button button-danger" id="activity-finish" type="button" ${!active ? "disabled" : ""}><i data-lucide="square"></i> Finish</button>
    </div>
    <div class="activity-controls"><button class="button button-secondary" id="activity-add-route" type="button"><i data-lucide="route"></i> Add Route</button><button class="button button-secondary" id="activity-stop-route" type="button" ${getActiveNavigation() ? "" : "disabled"}><i data-lucide="x-circle"></i> Stop guidance</button></div>
    <div class="route-guidance ${getActiveNavigation() ? "" : "is-hidden"}" id="nav-guidance"><i data-lucide="navigation"></i><div><strong>Navigation ready</strong><small>Choose a saved route to follow it while recording.</small></div></div>
    <p class="settings-note" id="gps-note">${snapshot.points?.length ? `${snapshot.points.length} GPS points recorded.` : "GPS permission is requested when you press Start. Poor-accuracy and duplicate points are filtered."}</p>`;
}

function updateActivityMetrics(snapshot) {
  const distance = document.getElementById("activity-distance");
  if (!distance) return;
  distance.textContent = formatDistance(snapshot.distanceMeters);
  document.getElementById("activity-duration").textContent = formatDuration(
    snapshot.elapsedMs,
  );
  document.getElementById("activity-speed").textContent = (
    metric(snapshot.currentSpeed) * 3.6
  ).toFixed(1);
  const pace = snapshot.paceMinutes;
  document.getElementById("activity-pace").textContent =
    pace && Number.isFinite(pace)
      ? `${Math.floor(pace)}:${String(Math.round((pace % 1) * 60)).padStart(2, "0")}`
      : "—";
  const note = document.getElementById("gps-note");
  if (note)
    note.textContent = gpsStatusMessage || `${snapshot.points.length} accepted GPS point${snapshot.points.length === 1 ? "" : "s"} · GPS accuracy ${snapshot.accuracy ? `±${Math.round(snapshot.accuracy)} m` : "waiting"}.`;
}
function setStatus(status) {
  const pill = document.getElementById("recording-status");
  if (!pill) return;
  pill.className = `recording-status ${status === "recording" ? "recording" : status === "paused" ? "paused" : ""}`;
  document.getElementById("recording-status-text").textContent =
    status === "recording"
      ? "Recording"
      : status === "paused"
        ? "Paused"
        : "Ready to record";
  const start = document.getElementById("activity-start"),
    pause = document.getElementById("activity-pause"),
    resume = document.getElementById("activity-resume"),
    finish = document.getElementById("activity-finish"),
    type = document.getElementById("activity-type");
  if (start) start.disabled = status !== "idle";
  if (pause) pause.disabled = status !== "recording";
  if (resume) resume.disabled = status !== "paused";
  if (finish) finish.disabled = status === "idle";
  if (type) type.disabled = status !== "idle";
}
function onTrackerUpdate(snapshot, meta = {}) {
  updateActivityMetrics(snapshot);

  // Keep the self-marker responsive to fresh device positions even when a
  // point is excluded from the recorded line because its accuracy is weak or
  // movement is below the track threshold. Large GPS jumps are intentionally
  // excluded from both the line and the marker to prevent visual teleporting.
  if (meta.point && meta.reason !== "gps-jump") {
    const accuracy = Number.isFinite(meta.point.accuracy)
      ? meta.point.accuracy
      : 0;
    if (getActiveNavigation() && isNavigationUsingExternalGPS()) {
      // The shared Activity GPS source also updates Navigation's blue marker,
      // including weak fixes; Navigation itself decides whether accuracy is
      // good enough to evaluate off-route progress.
      updateNavigation(meta.point);
    } else if (!getActiveNavigation()) {
      locateOnMap(meta.point.lat, meta.point.lon, accuracy);
      if (followLocation && accuracy <= 100)
        followUserOnMap(meta.point.lat, meta.point.lon);
    }
  }

  if (meta.accepted && meta.point) {
    gpsStatusMessage = `${snapshot.points.length} accepted GPS points · GPS accuracy ${snapshot.accuracy ? `±${Math.round(snapshot.accuracy)} m` : "available"}.`;
    updateActivityMetrics(snapshot);
    drawRecordedTrack(snapshot.points);
  } else if (meta.reason === "accuracy") {
    const note = document.getElementById("gps-note");
    gpsStatusMessage = `GPS accuracy is currently low (±${Math.round(snapshot.accuracy || meta.point?.accuracy || 0)} m). Your location marker is updated, but this fix was not added to the recorded route.`;
    if (note) note.textContent = gpsStatusMessage;
  } else if (meta.reason === "gps-temporary") {
    gpsStatusMessage = "GPS signal temporarily unavailable. Recording is still active and waiting for the next location update.";
    const note = document.getElementById("gps-note");
    if (note) note.textContent = gpsStatusMessage;
  } else if (meta.reason === "gps-permission") {
    gpsStatusMessage = "GPS permission was denied. Allow location access, then press Resume to retry. Your previously recorded points are preserved.";
    const note = document.getElementById("gps-note");
    if (note) note.textContent = gpsStatusMessage;
  } else if (meta.reason === "gps-start-failed") {
    gpsStatusMessage = "The browser could not start the GPS watcher. Check location access and press Resume to try again. Your existing route points are preserved.";
    const note = document.getElementById("gps-note");
    if (note) note.textContent = gpsStatusMessage;
  } else if (meta.reason === "gps-jump") {
    gpsStatusMessage = "An inaccurate GPS jump was ignored to protect your route and distance.";
    const note = document.getElementById("gps-note");
    if (note) note.textContent = gpsStatusMessage;
  } else if (meta.reason === "minimum-movement") {
    gpsStatusMessage = `${snapshot.points.length} accepted GPS points · Current position is updating; small movements are filtered from the route.`;
    const note = document.getElementById("gps-note");
    if (note) note.textContent = gpsStatusMessage;
  }
}
function beginTimer() {
  window.clearInterval(displayTimer);
  displayTimer = window.setInterval(() => {
    if (tracker?.isRecording) updateActivityMetrics(tracker.getSnapshot());
  }, 1000);
}
function finishTimer() {
  window.clearInterval(displayTimer);
  displayTimer = null;
}

function finishAndSave() {
  if (!tracker?.isRecording) return;
  const summary = tracker.finish();
  finishTimer();
  // If navigation was explicitly sharing this recorder's GPS watcher, stop
  // that dependent navigation session. Independent navigation keeps running.
  if (isNavigationUsingExternalGPS()) stopNavigation(false);
  setStatus("idle");
  if (summary.points.length < 2 || summary.distanceMeters < 2) {
    showToast(
      "Not enough GPS movement was recorded to save an activity.",
      "warning",
    );
    return;
  }
  const activity = {
    id: createId("activity"),
    type: selectedType,
    distanceMeters: summary.distanceMeters,
    durationMs: summary.elapsedMs,
    averageSpeed: summary.averageSpeed,
    averagePaceMinutes: summary.paceMinutes,
    points: summary.points,
    startedAt: summary.startedAt,
    finishedAt: new Date().toISOString(),
  };
  openModal({
    title: "Save completed activity",
    content: `<p>Your ${typeLabel(selectedType).toLowerCase()} has been recorded.</p><div class="metric-grid"><div class="metric-card"><small>Distance</small><strong>${formatDistance(activity.distanceMeters)}</strong></div><div class="metric-card"><small>Duration</small><strong>${formatDuration(activity.durationMs)}</strong></div></div><label class="form-field" for="recorded-route-name" style="margin-top:12px"><span>Name this route in your Saved Routes library</span><input class="modal-form-input" id="recorded-route-name" maxlength="60" value="${typeLabel(selectedType)} · ${new Date(activity.finishedAt).toLocaleDateString()}" placeholder="My recorded route"></label><p style="margin:8px 0 0">This saves the completed activity to History and a separate copy of its GPS route to Saved Routes.</p>`,
    confirmText: "Save to History & Routes",
    cancelText: "Discard",
    onConfirm: (close) => {
      const routeName = document
        .getElementById("recorded-route-name")
        ?.value.trim();
      if (!routeName) {
        showToast("Enter a name for your recorded route.", "warning");
        return;
      }
      try {
        const result = saveCompletedActivityAndRoute(activity, routeName);
        if (!result.saved) {
          showToast("The activity could not be saved. Check your browser storage space and try again.", "error", 6000);
          return;
        }
      } catch (error) {
        showToast(error.message || "The recorded activity and route could not be saved.", "error", 6000);
        return;
      }
      refreshDataLayers();
      close();
      clearRecordedTrack();
      tracker = null;
      showToast(
        "Activity saved to History and Saved Routes. Opening your transparent route PNG…",
        "success",
      );
      window.dispatchEvent(new CustomEvent("exerfit:activity-saved"));
      // The standalone export page reads this saved activity by its ID.
      // Its separate page/CSS/JS keeps PNG rendering independent from GPS recording.
      window.location.href = `route-export.html?activity=${encodeURIComponent(activity.id)}`;
    },
    onCancel: () => {
      clearRecordedTrack();
      tracker = null;
      const container = document.getElementById("panel-content");
      if (container?.dataset.panel === "activity")
        mountActivityPanel(container);
    },
  });
}

/**
 * Starts the independent Strava-style GPS recording mode.
 * It hides an orange preview route, but does not start turn-by-turn navigation.
 * If navigation is already active, its blue route remains independent.
 */
export function startLiveTracking() {
  if (tracker?.isRecording) {
    showToast("Live GPS tracking is already running.", "info");
    return false;
  }
  selectedType =
    document.getElementById("activity-type")?.value || selectedType;
  if (!getActiveNavigation()) clearPlannedRoute();
  clearRecordedTrack();
  gpsStatusMessage = "Waiting for your first GPS location fix…";
  tracker = new GPSTracker({
    activityType: selectedType,
    onUpdate: onTrackerUpdate,
    onError: (message, severity = "error") =>
      showToast(message, severity, severity === "warning" ? 4500 : 5500),
    onStatus: setStatus,
  });
  if (!tracker.start()) {
    tracker = null;
    return false;
  }
  beginTimer();
  showToast(`${typeLabel(selectedType)} live GPS tracking started.`, "success");
  return true;
}

export function mountActivityPanel(container) {
  container.innerHTML = getActivityPanelMarkup();
  container.dataset.panel = "activity";
  refreshIcons(container);
  const typeSelect = container.querySelector("#activity-type");
  typeSelect?.addEventListener("change", (event) => {
    selectedType = event.target.value;
  });
  container
    .querySelector("#follow-location")
    ?.addEventListener("change", (event) => {
      followLocation = event.target.checked;
    });
  container.querySelector("#activity-start")?.addEventListener("click", () => {
    selectedType = typeSelect?.value || selectedType;
    startLiveTracking();
  });
  container.querySelector("#activity-pause")?.addEventListener("click", () => {
    tracker?.pause();
    showToast("Activity paused.", "info");
  });
  container.querySelector("#activity-resume")?.addEventListener("click", () => {
    gpsStatusMessage = "Reconnecting to GPS. Your previous route points are preserved.";
    tracker?.resume();
    updateActivityMetrics(tracker?.getSnapshot() || { points: [], distanceMeters: 0, elapsedMs: 0, currentSpeed: 0, paceMinutes: null });
    showToast("Activity resumed.", "success");
  });
  container
    .querySelector("#activity-finish")
    ?.addEventListener("click", finishAndSave);
  container
    .querySelector("#activity-stop-route")
    ?.addEventListener("click", () => {
      stopNavigation(false);
      showToast("Route guidance stopped. GPS recording can continue.", "info");
    });
  container
    .querySelector("#activity-add-route")
    ?.addEventListener("click", openSavedRoutePicker);
  if (!navigationListenerAttached) {
    window.addEventListener("exerfit:navigation-state", (event) => {
      const stopButton = document.getElementById("activity-stop-route");
      if (stopButton) stopButton.disabled = !event.detail?.active;
    });
    navigationListenerAttached = true;
  }
  if (tracker?.isRecording) beginTimer();
  if (getActiveNavigation()) refreshNavigationGuidance();
}

function openSavedRoutePicker() {
  const routes = getUserData().routes.filter(
    (route) => route.routeType !== "recorded",
  );
  if (!routes.length) {
    openModal({
      title: "No saved routes yet",
      content:
        "<p>Search for a destination on the map, generate a planned route, and save it. Recorded tracks are available separately in Saved Routes.</p>",
      showCancel: false,
      confirmText: "Got it",
      onConfirm: (close) => close(),
    });
    return;
  }
  const options = routes
    .map(
      (route) =>
        `<button class="modal-route-option" type="button" data-route-id="${escapeHTML(route.id)}"><i data-lucide="route"></i><span><strong>${escapeHTML(route.name)}</strong><small>${formatDistance(route.distanceMeters)} · ${escapeHTML(route.mode)}</small></span></button>`,
    )
    .join("");
  openModal({
    title: "Add a saved route",
    content: `<p>Choose a planned route to display over your live GPS track.</p><div>${options}</div>`,
    showCancel: true,
    onConfirm: (close) => close(),
    confirmText: "Close",
  });
  document.querySelectorAll("[data-route-id]").forEach((button) =>
    button.addEventListener("click", () => {
      const route = routes.find((item) => item.id === button.dataset.routeId);
      if (!route) return;
      startNavigation(route);
      closeModalSafe();
      showToast(
        `Following ${route.name}. Your real GPS track remains separate.`,
        "success",
      );
      const content = document.getElementById("panel-content");
      if (content?.dataset.panel === "activity") mountActivityPanel(content);
    }),
  );
  refreshIcons(document.getElementById("app-modal-backdrop"));
}
function closeModalSafe() {
  document.getElementById("modal-close")?.click();
}

export function getTracker() {
  return tracker;
}
