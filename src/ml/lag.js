import { objectsEnabled, segmentStatus } from './segment.js';
import { owlEnabled, owlStatus } from './owl.js';

/** A plain warning when optional extras make a panel slower, or are still downloading. Null when nothing extra is on. */
export function lagNote() {
  if (owlEnabled()) {
    if (owlStatus() === 'loading') return 'Look for anything is still downloading (about 155 MB). This panel is slower until it finishes. Turn it off in Settings for faster panels.';
    if (owlStatus() === 'ready') return 'Look for anything is on, so each panel takes a few seconds longer. Turn it off in Settings for faster panels.';
  }
  if (objectsEnabled() && segmentStatus() === 'loading') return 'The object finder is still downloading, so the first panels are slower.';
  return null;
}
