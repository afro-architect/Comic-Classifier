/**
 * cameraPrefs.js - choose which camera the app uses.
 *
 * The app asks the browser for the front camera. This module remembers a
 * different choice (a specific lens, or front/back) and quietly applies it to
 * the next camera request, so the Flip button can cycle through every camera
 * the phone exposes (front, main back, ultra-wide, telephoto, ...).
 */

const pref = { deviceId: null, facing: null };
let patched = false;

function patch() {
  if (patched || typeof navigator === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
  patched = true;
  const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = (constraints) => {
    if (constraints && constraints.video && (pref.deviceId || pref.facing)) {
      const video = typeof constraints.video === 'object' ? { ...constraints.video } : {};
      if (pref.deviceId) {
        delete video.facingMode;
        video.deviceId = { exact: pref.deviceId };
      } else {
        video.facingMode = { ideal: pref.facing };
      }
      return original({ ...constraints, video }).catch((err) => {
        // the chosen lens vanished or refused: fall back to the default camera
        if (pref.deviceId) {
          pref.deviceId = null;
          return original(constraints);
        }
        throw err;
      });
    }
    return original(constraints);
  };
}

patch();

/** All cameras the browser exposes (labels appear once permission is granted). */
export async function listCameras() {
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter((d) => d.kind === 'videoinput');
  } catch (e) {
    return [];
  }
}

/** What the running camera reports about itself. */
export function currentTrackInfo(video) {
  const stream = video && video.srcObject;
  const track = stream && stream.getVideoTracks && stream.getVideoTracks()[0];
  if (!track) return null;
  const s = track.getSettings ? track.getSettings() : {};
  return { deviceId: s.deviceId, facingMode: s.facingMode, label: track.label || '' };
}

export function isBackFacing(info) {
  if (!info) return false;
  if (info.facingMode) return info.facingMode === 'environment';
  return /back|rear|environment/i.test(info.label);
}

export function preferDevice(deviceId) {
  pref.deviceId = deviceId;
  pref.facing = null;
}

export function preferFacing(facing) {
  pref.deviceId = null;
  pref.facing = facing;
}
