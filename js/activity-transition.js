/**
 * Ride-to-walk parking detection.
 *
 * Motorcycle: after in-vehicle or cycling becomes walking/still and
 * stays stopped for about two minutes, pin silently.
 * Car: the same moment asks 「要記住停車位置嗎？」 with 記 / 不用.
 *
 * Web fallback feeds speed into onSpeed because a page cannot see
 * Activity Recognition. The trail runs only during a trip, and on the
 * open page only, unless the native service is recording.
 */

export const STOP_HOLD_MS = 2 * 60 * 1000;
export const RIDE_SPEED_MPS = 2.5;
export const STOP_SPEED_MPS = 0.7;
export const CAR_PROMPT_TEXT = '要記住停車位置嗎？';
export const RIDE_ACTIVITIES = Object.freeze(['IN_VEHICLE', 'ON_BICYCLE']);
export const STOP_ACTIVITIES = Object.freeze(['WALKING', 'STILL']);

const RIDE = new Set(RIDE_ACTIVITIES);
const STOP = new Set(STOP_ACTIVITIES);

export function normalizeVehicle(type) {
  return type === 'car' ? 'car' : 'motorcycle';
}

function decisionFor(vehicleType) {
  if (vehicleType === 'motorcycle') {
    return { type: 'auto-pin', vehicle: 'motorcycle', notify: 'quiet' };
  }
  return {
    type: 'prompt',
    vehicle: 'car',
    text: CAR_PROMPT_TEXT,
    accept: '記',
    dismiss: '不用',
  };
}

export function createTransitionTracker(options = {}) {
  let vehicleType = normalizeVehicle(options.vehicleType);
  let phase = 'idle';
  let pendingSince = null;

  function beginStop(at) {
    if (phase === 'pending-stop') return null;
    phase = 'pending-stop';
    pendingSince = at;
    return null;
  }

  function beginRide() {
    phase = 'riding';
    pendingSince = null;
    return null;
  }

  function tick(at) {
    if (phase !== 'pending-stop' || pendingSince == null) return null;
    if (Number(at) - pendingSince < STOP_HOLD_MS) return null;
    phase = 'idle';
    pendingSince = null;
    return decisionFor(vehicleType);
  }

  function onActivity(activity, at) {
    if (RIDE.has(activity)) return beginRide();
    if (STOP.has(activity) && phase === 'riding') return beginStop(at);
    return tick(at);
  }

  function onSpeed(speedMps, at) {
    const speed = Number(speedMps);
    if (!Number.isFinite(speed) || speed < 0) return tick(at);
    if (speed >= RIDE_SPEED_MPS) return beginRide();
    if (speed <= STOP_SPEED_MPS && phase === 'riding') return beginStop(at);
    return tick(at);
  }

  function setVehicleType(type) {
    vehicleType = normalizeVehicle(type);
  }

  return {
    onActivity,
    onSpeed,
    tick,
    setVehicleType,
    getPhase: () => phase,
    getVehicleType: () => vehicleType,
  };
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
