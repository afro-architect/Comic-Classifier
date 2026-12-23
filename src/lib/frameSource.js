/**
 * frameSource.js - a sharper copy of the current camera (or still) frame.
 *
 * The classifier works on a 224 px capture. The AI cutout and depth models do
 * much better on finer detail (fingers are only a few pixels wide at 224), so
 * the camera panel registers where the frame comes from and this module draws
 * the same centred square, mirrored the same way, at a higher resolution.
 */

let getter = null;
let hi = null;
let crop = null; // [x0, y0, x1, y1] of the square frame that holds the hand or object
let kind = null; // 'hand' | 'object'

/** Point the drawing at the same part of the frame the classifier read (null = whole square). */
export function setCrop(box, by = null) {
  crop = box;
  kind = by;
}

/** True when the drawing is following a found hand or object. */
export function hasCrop() {
  return !!crop;
}

/** True when the finder chose an object (held or not) rather than a bare hand. */
export function cropIsObject() {
  return !!crop && kind === 'object';
}

/** fn() -> { el: HTMLVideoElement | HTMLImageElement, mirrored: boolean } */
export function setFrameSource(fn) {
  getter = fn;
}

/** The current frame as a square canvas of `size` px, or null when there is no live frame. */
export function grabHires(size = 448) {
  if (!getter || typeof document === 'undefined') return null;
  try {
    const s = getter();
    const el = s && s.el;
    if (!el) return null;
    const sw = el.videoWidth || el.naturalWidth || el.width;
    const sh = el.videoHeight || el.naturalHeight || el.height;
    if (!sw || !sh) return null;
    if (!hi || hi.width !== size) {
      hi = document.createElement('canvas');
      hi.width = size;
      hi.height = size;
    }
    const ctx = hi.getContext('2d');
    const side = Math.min(sw, sh);
    let sx = (sw - side) / 2;
    let sy = (sh - side) / 2;
    let span = side;
    if (crop) {
      // the box is in on-screen coordinates, so flip it back for a mirrored camera
      const x0 = s.mirrored ? 1 - crop[2] : crop[0];
      sx += x0 * side;
      sy += crop[1] * side;
      span = (crop[2] - crop[0]) * side;
    }
    ctx.save();
    if (s.mirrored) {
      ctx.translate(size, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(el, sx, sy, span, span, 0, 0, size, size);
    ctx.restore();
    return hi;
  } catch (e) {
    return null;
  }
}
