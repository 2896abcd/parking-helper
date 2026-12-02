/**
 * Ride-to-stop detection. Motorcycle and car share one flow.
 * Walking off the vehicle asks after a short confirmation.
 * Sitting still, as at a red light, waits much longer.
 * 記 keeps the fix from the moment the vehicle first came to rest.
 */

export const RIDE_SPEED_MPS = 2.5;
export const STOP_SPEED_MPS = 0.7;
export const WALK_CONFIRM_MS = 15 * 1000;
export const STILL_CONFIRM_MS = 3 * 60 * 1000;
export const STOP_UPGRADE_MS = 8000;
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
    const pending = phase === 'pending-walk' || phase === 'pending-still';
    const wasRiding = phase === 'riding';
    phase = 'riding';
    pendingSince = null;
    restAt = null;
    if (pending) return { type: 'cancel-prompt' };
    if (wasRiding) return null;
    return { type: 'ride-started' };
  }

  function armRest(at) {
    if (restAt == null) restAt = at;
    return { type: 'rest', detectedAt: restAt };
  }

  function finishPending(at) {
    const detectedAt = restAt == null ? pendingSince : restAt;
    phase = 'idle';
    pendingSince = null;
    restAt = null;
    return promptDecision(detectedAt == null ? at : detectedAt);
  }

  function tick(at) {
    if (pendingSince == null) return null;
    if (phase === 'pending-walk' && at - pendingSince >= WALK_CONFIRM_MS) return finishPending(at);
    if (phase === 'pending-still' && at - pendingSince >= STILL_CONFIRM_MS) return finishPending(at);
    return null;
  }

  function noteWalk(at) {
    if (phase === 'riding' || phase === 'pending-still') {
      const firstLeave = phase === 'riding';
      if (firstLeave) restAt = at;
      phase = 'pending-walk';
      pendingSince = at;
      return firstLeave ? armRest(at) : tick(at);
    }
    if (phase !== 'pending-walk') return null;
    return tick(at);
  }

  function noteStill(at) {
    if (phase === 'pending-walk') {
      const confirmed = tick(at);
      if (confirmed) return confirmed;
      phase = 'pending-still';
      pendingSince = at;
      return null;
    }
    if (phase === 'riding') {
      restAt = at;
      phase = 'pending-still';
      pendingSince = at;
      return armRest(at);
    }
    if (phase !== 'pending-still') return null;
    return tick(at);
  }

  function onActivity(activity, at) {
    if (RIDE.has(activity)) return beginRide();
    if (WALK.has(activity)) return noteWalk(at);
    if (activity === 'STILL') return noteStill(at);
    if (EXIT_RIDE.has(activity)) {
      if (phase === 'riding') return noteStill(at);
      return tick(at);
    }
    return tick(at);
  }

  function onSpeed(speedMps, at) {
    const speed = Number(speedMps);
    if (!Number.isFinite(speed) || speed < 0) return tick(at);
    if (speed >= RIDE_SPEED_MPS) return beginRide();
    if (speed <= STOP_SPEED_MPS) return noteStill(at);
    return noteWalk(at);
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
  return phase === 'riding'
    || phase === 'pending-stop'
    || phase === 'pending-walk'
    || phase === 'pending-still';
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
