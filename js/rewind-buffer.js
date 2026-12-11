/**
 * On-device rewind trail.
 * One sample per minute, keep two hours, drop anything older.
 * The interval and retention are fixed. There is no user setting.
 */

export const INTERVAL_MS = 60 * 1000;
export const RETENTION_MS = 2 * 60 * 60 * 1000;
export const LOOKUP_TOLERANCE_MS = 90 * 1000;
export const PRESETS_MIN = Object.freeze([5, 10, 15, 30]);
export const REWIND_MIN_MINUTES = 1;
export const REWIND_MAX_MINUTES = 120;

function isValidPoint(point) {
  if (!point || typeof point !== 'object') return false;
  const t = Number(point.t);
  const lat = Number(point.lat);
  const lng = Number(point.lng);
  if (!Number.isFinite(t) || !Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return false;
  return true;
}

/**
 * Drop points older than the retention window, and points more than
 * two minutes in the future (clock garbage). Newest last.
 */
export function pruneTrail(points, now, retentionMs = RETENTION_MS) {
  const at = Number(now);
  if (!Number.isFinite(at)) return [];
  const cutoff = at - retentionMs;
  const futureLimit = at + 2 * 60 * 1000;
  return (Array.isArray(points) ? points : [])
    .filter((point) => {
      if (!isValidPoint(point)) return false;
      const t = Number(point.t);
      return t >= cutoff && t <= futureLimit;
    })
    .map((point) => ({
      t: Number(point.t),
      lat: Number(point.lat),
      lng: Number(point.lng),
      accuracy: Number.isFinite(Number(point.accuracy)) ? Number(point.accuracy) : null,
    }))
    .sort((a, b) => a.t - b.t);
}

/**
 * Keep the latest sample in each fixed one-minute bucket, then prune.
 * Batches from a fused provider collapse the same way.
 */
export function ingestSamples(points, samples, now, intervalMs = INTERVAL_MS) {
  const bucketMs = Number(intervalMs) > 0 ? Number(intervalMs) : INTERVAL_MS;
  const merged = []
    .concat(Array.isArray(points) ? points : [], Array.isArray(samples) ? samples : [])
    .filter(isValidPoint)
    .sort((a, b) => Number(a.t) - Number(b.t));
  const buckets = new Map();
  merged.forEach((point) => {
    const bucket = Math.floor(Number(point.t) / bucketMs);
    buckets.set(bucket, point);
  });
  const deduped = Array.from(buckets.values());
  return pruneTrail(deduped, now);
}

/**
 * Point closest to `minutes` ago. Null when the nearest sample is
 * farther than the tolerance (a gap, not a guess).
 * An equal distance prefers the earlier sample.
 */
/**
 * Custom rewind minutes. Only a whole number from 1 to 120.
 * Blank, decimals, words, and out-of-range values are rejected.
 */
export function parseRewindMinutes(raw) {
  const text = String(raw ?? '').trim();
  if (!/^[0-9]+$/.test(text)) return null;
  const minutes = Number(text);
  if (!Number.isInteger(minutes) || minutes < REWIND_MIN_MINUTES || minutes > REWIND_MAX_MINUTES) return null;
  return minutes;
}

export function lookupMinutesAgo(points, minutes, now, toleranceMs = LOOKUP_TOLERANCE_MS) {
  const mins = Number(minutes);
  const at = Number(now);
  if (!Number.isFinite(mins) || mins < 0 || !Number.isFinite(at)) return null;
  const pruned = pruneTrail(points, at);
  if (!pruned.length) return null;
  const target = at - mins * 60 * 1000;
  const tolerance = Number(toleranceMs);
  let best = null;
  let bestDiff = Infinity;
  pruned.forEach((point) => {
    const diff = Math.abs(point.t - target);
    const closer = diff < bestDiff;
    const tieEarlier = diff === bestDiff && best && point.t < best.t;
    if (closer || tieEarlier) {
      best = point;
      bestDiff = diff;
    }
  });
  if (!best || bestDiff > tolerance) return null;
  return best;
}
