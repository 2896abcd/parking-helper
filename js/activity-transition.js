/**
 * Ride-to-stop detection. Motorcycle and car share one flow.
 * About three minutes after the vehicle stops, ask out loud.
 * Riding again before that cancels the wait.
 * 記 keeps the fix from the moment the vehicle first came to rest.
 */

export const RIDE_SPEED_MPS = 2.5;
export const STOP_SPEED_MPS = 0.7;
export const PARK_REMIND_MS = 3 * 60 * 1000;
export const STOP_UPGRADE_MS = 8000;
export const ARRIVAL_CLEAR_METERS = 40;
export const ARRIVAL_LEAVE_METERS = 80;
export const ARRIVAL_COOLDOWN_MS = 3 * 60 * 1000;
export const ARRIVAL_LEAVE_HOLD_MS = 20 * 1000;
export const RECENT_STOP_MS = 30 * 60 * 1000;
export const CAR_PROMPT_TEXT = '要記住停車位置嗎？';
export const RIDE_ACTIVITIES = Object.freeze(['IN_VEHICLE', 'ON_BICYCLE']);
export const WALK_ACTIVITIES = Object.freeze(['WALKING', 'ON_FOOT']);
export const EXIT_RIDE_ACTIVITIES = Object.freeze(['EXIT_IN_VEHICLE', 'EXIT_ON_BICYCLE']);

const RIDE = new Set(RIDE_ACTIVITIES);
const WALK = new Set(WALK_ACTIVITIES);
const EXIT_RIDE = new Set(EXIT_RIDE_ACTIVITIES);

export function promptDecision(at) {
  return {
    type: 'prompt',
    text: CAR_PROMPT_TEXT,
    accept: '記',
    dismiss: '不用',
    detectedAt: at,
  };
}

export function createTransitionTracker() {
  let phase = 'idle';
  let pendingSince = null;
  let restAt = null;

  function beginRide() {
    const pending = phase === 'pending-stop';
    const wasRiding = phase === 'riding';
    phase = 'riding';
    pendingSince = null;
    restAt = null;
    if (pending) return { type: 'cancel-prompt' };
    if (wasRiding) return null;
    return { type: 'ride-started' };
  }

  function beginStop(at) {
    if (phase === 'pending-stop') return tick(at);
    if (phase !== 'riding') return null;
    phase = 'pending-stop';
    pendingSince = at;
    restAt = at;
    return { type: 'rest', detectedAt: at };
  }

  function tick(at) {
    if (phase !== 'pending-stop' || pendingSince == null) return null;
    if (at - pendingSince < PARK_REMIND_MS) return null;
    const detectedAt = restAt == null ? pendingSince : restAt;
    phase = 'idle';
    pendingSince = null;
    restAt = null;
    return promptDecision(detectedAt);
  }

  function onActivity(activity, at) {
    if (RIDE.has(activity)) return beginRide();
    if (WALK.has(activity) || activity === 'STILL' || EXIT_RIDE.has(activity)) return beginStop(at);
    return tick(at);
  }

  function onSpeed(speedMps, at) {
    const speed = Number(speedMps);
    if (!Number.isFinite(speed) || speed < 0) return tick(at);
    if (speed >= RIDE_SPEED_MPS) return beginRide();
    if (speed <= STOP_SPEED_MPS) return beginStop(at);
    return beginStop(at);
  }

  return {
    onActivity,
    onSpeed,
    tick,
    getPhase: () => phase,
  };
}

/**
 * Holds the fix from the stop itself.
 * The first usable fix sticks. A later fix can replace it only within
 * 8 seconds, and only when that later fix is known to be nearly still.
 * accept() returns that stored fix, however late the tap is.
 */
export function createStopCapture() {
  let detectedAt = null;
  let fix = null;

  function begin(at) {
    detectedAt = Number(at);
    fix = null;
  }

  function offer(sample, at) {
    if (detectedAt == null || !sample) return current();
    const lat = Number(sample.lat);
    const lng = Number(sample.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return current();
    const sampleTime = Number.isFinite(Number(sample.t)) ? Number(sample.t) : Number(at);
    const speed = Number(sample.speed);
    const knownSlow = Number.isFinite(speed) && speed >= 0 && speed <= 1;
    const takenAtDetection = Number.isFinite(sampleTime) && sampleTime >= detectedAt - 3000;
    const next = {
      lat,
      lng,
      accuracy: Number.isFinite(Number(sample.accuracy)) ? Number(sample.accuracy) : null,
      speed: knownSlow ? speed : null,
      t: Number.isFinite(sampleTime) ? sampleTime : Number(at),
    };
    if (!fix) {
      if (takenAtDetection || knownSlow) fix = next;
      return current();
    }
    if (Number(at) - detectedAt <= STOP_UPGRADE_MS && knownSlow) fix = next;
    return current();
  }

  function current() {
    return fix ? { ...fix } : null;
  }

  function accept() {
    const saved = current();
    detectedAt = null;
    fix = null;
    return saved;
  }

  function dismiss() {
    detectedAt = null;
    fix = null;
  }

  return { begin, offer, accept, dismiss, current };
}

/**
 * Balanced trail fixes run only while a trip is underway.
 * The web page records only while it is visible. The native service
 * records on its own, so the page watcher stays off.
 * A pin is always one high-accuracy reading, never the trail rate.
 */
export function trailShouldRun({ phase, visible, native }) {
  if (native) return false;
  if (!visible) return false;
  return phase === 'riding' || phase === 'pending-stop';
}

/**
 * After a spot is saved, ask to clear only once the phone has left,
 * stayed away, waited out the cooldown, and then come back.
 * 先留著 keeps the question down until the phone leaves again.
 */
export function stepArrivalWatch(watch, { meters, now }) {
  const at = Number(now);
  const distance = Number(meters);
  const next = {
    id: watch && watch.id,
    since: Number(watch && watch.since),
    left: !!(watch && watch.left),
    outsideSince: Number(watch && watch.outsideSince) || 0,
    snoozed: !!(watch && watch.snoozed),
    prompted: !!(watch && watch.prompted),
  };
  if (!Number.isFinite(next.since)) next.since = Number.isFinite(at) ? at : 0;
  if (!Number.isFinite(distance) || distance < 0 || !Number.isFinite(at)) {
    return { watch: next, offer: false };
  }
  if (distance > ARRIVAL_LEAVE_METERS) {
    if (!next.outsideSince) next.outsideSince = at;
    if (at - next.outsideSince >= ARRIVAL_LEAVE_HOLD_MS) {
      next.left = true;
      next.snoozed = false;
      next.prompted = false;
    }
  } else {
    next.outsideSince = 0;
  }
  const cooled = at - next.since >= ARRIVAL_COOLDOWN_MS;
  const back = distance <= ARRIVAL_CLEAR_METERS;
  const offer = next.left && cooled && back && !next.snoozed && !next.prompted;
  if (offer) next.prompted = true;
  return { watch: next, offer };
}

export function snoozeArrivalWatch(watch) {
  return { ...(watch || {}), snoozed: true, prompted: true };
}

export function isFreshStop(detectedAt, now, windowMs = RECENT_STOP_MS) {
  const at = Number(detectedAt);
  const t = Number(now);
  return Number.isFinite(at) && Number.isFinite(t) && t >= at && t - at <= windowMs;
}

export function samplePolicy(purpose) {
  if (purpose === 'pin') {
    return {
      priority: 'high',
      single: true,
      intervalMs: 0,
      maxBatchDelayMs: 0,
    };
  }
  return {
    priority: 'balanced',
    single: false,
    intervalMs: 60 * 1000,
    maxBatchDelayMs: 3 * 60 * 1000,
  };
}
