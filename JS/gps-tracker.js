/* FILE PURPOSE: Collects GPS points, filters inaccurate points, and tracks activity timing. */
/* =========================================================
   FILE: gps-tracker.js
   PURPOSE: Captures real device GPS points for outdoor activities.
   Responsibilities: permission handling, filtering noisy GPS points,
   safe watcher lifecycle, pause/resume, distance, and active time.
========================================================= */
const MIN_ACCURACY_METERS = 45; // Track only reasonably accurate GPS fixes.
const MIN_POINT_DISTANCE_METERS = 4; // Ignore tiny movement caused by GPS jitter.
const MAX_SPEED_BY_ACTIVITY = {
  walking: 8,
  hiking: 8,
  running: 12,
  cycling: 35,
};
const ERROR_TOAST_INTERVAL_MS = 12000; // Avoid repeatedly interrupting the user.

function haversine(a, b) {
  const radius = 6371000;
  const rad = (value) => (value * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) *
      Math.cos(rad(b.lat)) *
      Math.sin(dLon / 2) ** 2;
  return 2 * radius * Math.asin(Math.sqrt(h));
}

export default class GPSTracker {
  constructor({ onUpdate, onError, onStatus, activityType = "walking" } = {}) {
    this.onUpdate = onUpdate || (() => {});
    this.activityType = Object.prototype.hasOwnProperty.call(
      MAX_SPEED_BY_ACTIVITY,
      activityType,
    )
      ? activityType
      : "walking";
    this.onError = onError || (() => {});
    this.onStatus = onStatus || (() => {});
    this.watchId = null;
    this.watchGeneration = 0;
    this.points = [];
    this.distanceMeters = 0;
    this.isRecording = false;
    this.isPaused = false;
    this.activeStartedAt = null;
    this.accumulatedActiveMs = 0;
    this.startedAt = null;
    this.lastSpeed = 0;
    this.lastAccuracy = null;
    this.lastErrorToastAt = 0;
  }

  start() {
    const hostname = window.location.hostname;
    const localHost =
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "[::1]";
    if (!window.isSecureContext && !localHost) {
      this.onError(
        "GPS recording requires HTTPS on phones and tablets. Open ExerFit with a secure HTTPS address, then allow location access.",
      );
      this.onStatus("idle");
      return false;
    }
    if (!navigator.geolocation) {
      this.onError("This browser does not support GPS location.");
      this.onStatus("idle");
      return false;
    }
    if (this.isRecording) return true;

    this.points = [];
    this.distanceMeters = 0;
    this.accumulatedActiveMs = 0;
    this.startedAt = new Date().toISOString();
    this.activeStartedAt = Date.now();
    this.lastSpeed = 0;
    this.lastAccuracy = null;
    this.lastErrorToastAt = 0;
    this.isRecording = true;
    this.isPaused = false;
    this.watchPosition();
    this.onStatus("recording");
    return true;
  }

  watchPosition() {
    if (!navigator.geolocation || !this.isRecording || this.isPaused) return;
    this.stopWatch();
    const generation = this.watchGeneration;
    try {
      this.watchId = navigator.geolocation.watchPosition(
        (position) => {
          // Ignore callbacks queued by an older watch after pause/resume/finish.
          if (generation !== this.watchGeneration) return;
          this.handlePosition(position);
        },
        (error) => {
          if (generation !== this.watchGeneration) return;
          this.handleError(error);
        },
        {
          enableHighAccuracy: true,
          maximumAge: 1500,
          timeout: 25000,
        },
      );
    } catch (error) {
      this.handleError({ code: 0, message: error?.message || "The browser could not start GPS." });
    }
  }

  handlePosition(position) {
    if (!this.isRecording || this.isPaused || !position?.coords) return;
    const { latitude, longitude, accuracy, speed } = position.coords;
    const timestamp = Number(position.timestamp) || Date.now();
    if (
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      Math.abs(latitude) > 90 ||
      Math.abs(longitude) > 180
    )
      return;

    const point = {
      lat: latitude,
      lon: longitude,
      timestamp,
      accuracy: Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : null,
      speed: Number.isFinite(speed) && speed >= 0 ? speed : null,
    };
    this.lastAccuracy = point.accuracy;

    // Low-accuracy fixes still update the live self-marker through onUpdate,
    // but are not included in the saved track or distance calculation.
    if (point.accuracy !== null && point.accuracy > MIN_ACCURACY_METERS) {
      this.onUpdate(this.getSnapshot(), {
        accepted: false,
        reason: "accuracy",
        point,
      });
      return;
    }

    const previous = this.points[this.points.length - 1];
    if (previous) {
      const segmentMeters = haversine(previous, point);
      const seconds = Math.max((timestamp - previous.timestamp) / 1000, 0.5);
      const accuracyNoiseFloor = Math.max(
        MIN_POINT_DISTANCE_METERS,
        Math.min(
          12,
          ((previous.accuracy || 0) + (point.accuracy || 0)) * 0.15,
        ),
      );
      if (segmentMeters < accuracyNoiseFloor) {
        // The marker can continue following a user who is moving slowly or
        // standing still without adding GPS jitter to the recorded line.
        this.onUpdate(this.getSnapshot(), {
          accepted: false,
          reason: "minimum-movement",
          point,
        });
        return;
      }
      const maxSpeed = MAX_SPEED_BY_ACTIVITY[this.activityType];
      if (segmentMeters / seconds > maxSpeed) {
        this.onUpdate(this.getSnapshot(), {
          accepted: false,
          reason: "gps-jump",
          point,
        });
        return;
      }
      this.distanceMeters += segmentMeters;
      this.lastSpeed = segmentMeters / seconds;
    } else {
      this.lastSpeed = point.speed || 0;
    }

    this.points.push(point);
    this.onUpdate(this.getSnapshot(), { accepted: true, point });
  }

  handleError(error = {}) {
    const messages = {
      1: "GPS permission was denied. Allow location access in your browser settings, then press Resume to retry.",
      2: "GPS location is temporarily unavailable. Keep moving to an open area; recording is still active and will recover when a fix returns.",
      3: "GPS took too long to respond. Recording is still active and waiting for another location update.",
    };
    const message =
      messages[error.code] || error.message || "A GPS error occurred. Recording is waiting for location updates.";

    if (error.code === 1 || error.code === 0) {
      // Permission denial needs a user action. Code 0 is used for an
      // unexpected synchronous watchPosition startup failure; in that case
      // there is no active watcher to recover, so pause and let the user retry.
      this.stopWatch();
      if (this.activeStartedAt)
        this.accumulatedActiveMs += Date.now() - this.activeStartedAt;
      this.activeStartedAt = null;
      this.isPaused = true;
      this.onStatus("paused");
      const reason = error.code === 1 ? "gps-permission" : "gps-start-failed";
      this.onUpdate(this.getSnapshot(), { accepted: false, reason });
      this.onError(
        error.code === 1
          ? message
          : `GPS could not start: ${message} Try Resume after checking location access.`,
        "error",
      );
      return;
    }

    // TIMEOUT and POSITION_UNAVAILABLE are transient. Do not clear the watch,
    // pause the activity, or stop the elapsed-time clock. Browsers can deliver
    // another successful watchPosition callback after these errors.
    this.onUpdate(this.getSnapshot(), { accepted: false, reason: "gps-temporary" });
    const now = Date.now();
    if (now - this.lastErrorToastAt >= ERROR_TOAST_INTERVAL_MS) {
      this.lastErrorToastAt = now;
      this.onError(message, "warning");
    }
  }

  pause() {
    if (!this.isRecording || this.isPaused) return;
    if (this.activeStartedAt)
      this.accumulatedActiveMs += Date.now() - this.activeStartedAt;
    this.isPaused = true;
    this.activeStartedAt = null;
    this.stopWatch();
    this.onStatus("paused");
  }

  resume() {
    if (!this.isRecording || !this.isPaused) return;
    this.isPaused = false;
    this.activeStartedAt = Date.now();
    this.watchPosition();
    this.onStatus("recording");
  }

  stopWatch() {
    if (this.watchId !== null && navigator.geolocation)
      navigator.geolocation.clearWatch(this.watchId);
    this.watchId = null;
    this.watchGeneration += 1;
  }

  getElapsedMs() {
    return (
      this.accumulatedActiveMs +
      (this.isRecording && !this.isPaused && this.activeStartedAt
        ? Date.now() - this.activeStartedAt
        : 0)
    );
  }

  getSnapshot() {
    const elapsedMs = this.getElapsedMs();
    const elapsedSeconds = elapsedMs / 1000;
    const averageSpeed =
      elapsedSeconds > 0 ? this.distanceMeters / elapsedSeconds : 0;
    const paceMinutes =
      this.distanceMeters > 0
        ? elapsedSeconds / 60 / (this.distanceMeters / 1000)
        : null;
    return {
      points: [...this.points],
      distanceMeters: this.distanceMeters,
      elapsedMs,
      currentSpeed: this.lastSpeed,
      averageSpeed,
      paceMinutes,
      accuracy: this.lastAccuracy,
      startedAt: this.startedAt,
    };
  }

  finish() {
    if (!this.isRecording) return this.getSnapshot();
    if (!this.isPaused && this.activeStartedAt)
      this.accumulatedActiveMs += Date.now() - this.activeStartedAt;
    this.stopWatch();
    this.isRecording = false;
    this.isPaused = false;
    this.activeStartedAt = null;
    this.onStatus("finished");
    return this.getSnapshot();
  }
}
