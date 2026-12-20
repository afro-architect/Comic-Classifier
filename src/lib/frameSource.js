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
    const sx = (sw - side) / 2;
    const sy = (sh - side) / 2;
    ctx.save();
    if (s.mirrored) {
      ctx.translate(size, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(el, sx, sy, side, side, 0, 0, size, size);
    ctx.restore();
    return hi;
  } catch (e) {
    return null;
  }
}
