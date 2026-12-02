/* FILE PURPOSE: Imports, stores, previews, and plays a user's personal alarm sound. */
/* =========================================================
   FILE: alarm-audio.js
   PURPOSE: Stores one custom workout alarm per signed-in user in IndexedDB.
   Audio blobs are intentionally not written to localStorage because they
   can be much larger than normal application settings.
========================================================= */
import { getCurrentUser } from "./storage.js";

const DATABASE_NAME = "exerfit-media-library";
const DATABASE_VERSION = 1;
const STORE_NAME = "workout-alarm-sounds";
const MAX_AUDIO_BYTES = 15 * 1024 * 1024; // 15 MB per custom alarm.
const ALLOWED_EXTENSIONS = /\.(mp3|wav|ogg|oga|m4a|aac|flac|webm|aiff|aif)$/i;
const MIME_BY_EXTENSION = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  flac: "audio/flac",
  webm: "audio/webm",
  aiff: "audio/aiff",
  aif: "audio/aiff",
};

let databasePromise = null;
let cachedUserId = null;
let cachedAlarmRecord;
let activeAudio = null;
let activeObjectUrl = null;

function currentUserId() {
  const userId = getCurrentUser()?.id;
  if (!userId) throw new Error("Sign in to save a personal workout alarm.");
  return userId;
}

function openDatabase() {
  if (!("indexedDB" in window)) {
    return Promise.reject(
      new Error("This browser does not support IndexedDB audio storage."),
    );
  }
  if (databasePromise) return databasePromise;

  databasePromise = new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: "userId" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      databasePromise = null;
      reject(request.error || new Error("Could not open alarm sound storage."));
    };
    request.onblocked = () => {
      databasePromise = null;
      reject(new Error("Alarm sound storage is busy in another ExerFit tab. Close the other tab and try again."));
    };
  });
  return databasePromise;
}

async function runStoreRequest(mode, createRequest) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, mode);
    const store = transaction.objectStore(STORE_NAME);
    let request;
    try {
      request = createRequest(store);
    } catch (error) {
      reject(error);
      return;
    }
    let result;
    request.onsuccess = () => {
      result = request.result;
    };
    request.onerror = () => reject(request.error || new Error("Alarm sound storage request failed."));
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => reject(transaction.error || new Error("Could not update alarm sound storage."));
    transaction.onabort = () => reject(transaction.error || new Error("Alarm sound storage was interrupted."));
  });
}

export async function getStoredAlarm() {
  const userId = currentUserId();
  if (cachedUserId === userId && cachedAlarmRecord !== undefined)
    return cachedAlarmRecord;
  const record = await runStoreRequest("readonly", (store) => store.get(userId));
  cachedUserId = userId;
  cachedAlarmRecord = record?.blob
    ? {
        name: record.name || "Personal alarm sound",
        type: record.type || record.blob.type || "audio/*",
        size: Number(record.size) || record.blob.size || 0,
        blob: record.blob,
      }
    : null;
  return cachedAlarmRecord;
}

export async function saveStoredAlarm(file) {
  if (!(file instanceof Blob) || !file.size)
    throw new Error("Choose a valid audio file first.");
  if (file.size > MAX_AUDIO_BYTES)
    throw new Error("The alarm file is too large. Choose an audio file up to 15 MB.");
  if (!file.type.startsWith("audio/") && !ALLOWED_EXTENSIONS.test(file.name || ""))
    throw new Error("Choose an audio file such as MP3, WAV, OGG, M4A, AAC, or FLAC.");

  const userId = currentUserId();
  const extension = String(file.name || "").split(".").pop().toLowerCase();
  const inferredType = MIME_BY_EXTENSION[extension] || "audio/*";
  const normalizedType = file.type || inferredType;
  // Some mobile file pickers return an empty MIME type. Re-wrap those files
  // with a known type based on the extension so media players can decode them.
  const audioBlob = file.type
    ? file
    : new Blob([file], { type: normalizedType });
  const record = {
    userId,
    blob: audioBlob,
    name: String(file.name || "Personal alarm sound").slice(0, 140),
    type: normalizedType,
    size: file.size,
    updatedAt: new Date().toISOString(),
  };
  await runStoreRequest("readwrite", (store) => store.put(record));
  cachedUserId = userId;
  cachedAlarmRecord = {
    name: record.name,
    type: record.type,
    size: record.size,
    blob: record.blob,
  };
  return { name: record.name, type: record.type, size: record.size };
}

export async function removeStoredAlarm() {
  const userId = currentUserId();
  stopStoredAlarm();
  await runStoreRequest("readwrite", (store) => store.delete(userId));
  cachedUserId = userId;
  cachedAlarmRecord = null;
}

function releasePlayback() {
  if (activeAudio) {
    activeAudio.pause();
    activeAudio.removeAttribute("src");
    activeAudio.load();
    activeAudio = null;
  }
  if (activeObjectUrl) {
    URL.revokeObjectURL(activeObjectUrl);
    activeObjectUrl = null;
  }
}

export function stopStoredAlarm() {
  releasePlayback();
}

export async function playStoredAlarm() {
  const userId = currentUserId();
  // Preloaded or recently selected audio avoids an IndexedDB await between a
  // user's Test click and audio.play(), which is important on mobile browsers.
  const stored =
    cachedUserId === userId && cachedAlarmRecord !== undefined
      ? cachedAlarmRecord
      : await getStoredAlarm();
  if (!stored) return false;

  releasePlayback();
  const objectUrl = URL.createObjectURL(stored.blob);
  const audio = new Audio(objectUrl);
  audio.preload = "auto";
  audio.volume = 1;
  activeObjectUrl = objectUrl;
  activeAudio = audio;

  const cleanup = () => {
    if (activeAudio !== audio) return;
    releasePlayback();
  };
  audio.addEventListener("ended", cleanup, { once: true });
  audio.addEventListener("error", cleanup, { once: true });

  try {
    await audio.play();
    return true;
  } catch (error) {
    cleanup();
    console.warn("Custom alarm playback failed.", error);
    throw new Error("The custom alarm could not play. Try another audio format or use the default sound.");
  }
}
