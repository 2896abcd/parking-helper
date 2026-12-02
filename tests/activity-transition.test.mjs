import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  STOP_HOLD_MS,
  CAR_PROMPT_TEXT,
  createTransitionTracker,
  trailShouldRun,
  samplePolicy,
} from '../js/activity-transition.js';

const T0 = Date.parse('2026-12-02T18:00:00+08:00');
const MIN = 60 * 1000;

describe('ride to walk', () => {
  test('motorcycle pins quietly after walking for two minutes', () => {
    const tracker = createTransitionTracker({ vehicleType: 'motorcycle' });
    assert.equal(tracker.onActivity('IN_VEHICLE', T0), null);
    assert.equal(tracker.getPhase(), 'riding');
    assert.equal(tracker.onActivity('WALKING', T0 + 1000), null);
    assert.equal(tracker.getPhase(), 'pending-stop');
    assert.equal(tracker.tick(T0 + 1000 + STOP_HOLD_MS - 1), null);
    const decision = tracker.tick(T0 + 1000 + STOP_HOLD_MS);
    assert.deepEqual(decision, {
      type: 'auto-pin',
      vehicle: 'motorcycle',
      notify: 'quiet',
    });
    assert.equal(tracker.getPhase(), 'idle');
    assert.equal(tracker.tick(T0 + 1000 + STOP_HOLD_MS + MIN), null);
  });

  test('cycling into still uses the same two-minute hold', () => {
    const tracker = createTransitionTracker({ vehicleType: 'motorcycle' });
    tracker.onActivity('ON_BICYCLE', T0);
    tracker.onActivity('STILL', T0 + 5000);
    const decision = tracker.tick(T0 + 5000 + STOP_HOLD_MS);
    assert.equal(decision.type, 'auto-pin');
    assert.equal(decision.notify, 'quiet');
  });

  test('moving again before two minutes cancels the pin', () => {
    const tracker = createTransitionTracker({ vehicleType: 'motorcycle' });
    tracker.onActivity('IN_VEHICLE', T0);
    tracker.onActivity('WALKING', T0 + MIN);
    tracker.onActivity('IN_VEHICLE', T0 + MIN + 30 * 1000);
    assert.equal(tracker.getPhase(), 'riding');
    assert.equal(tracker.tick(T0 + 10 * MIN), null);
    assert.equal(tracker.getPhase(), 'riding');
  });

  test('walking with no ride before it does nothing', () => {
    const tracker = createTransitionTracker({ vehicleType: 'motorcycle' });
    assert.equal(tracker.onActivity('WALKING', T0), null);
    assert.equal(tracker.onActivity('STILL', T0 + STOP_HOLD_MS), null);
    assert.equal(tracker.getPhase(), 'idle');
  });

  test('car asks with the exact prompt instead of pinning silently', () => {
    const tracker = createTransitionTracker({ vehicleType: 'car' });
    tracker.onActivity('IN_VEHICLE', T0);
    tracker.onActivity('WALKING', T0);
    const decision = tracker.tick(T0 + STOP_HOLD_MS);
    assert.equal(decision.type, 'prompt');
    assert.equal(decision.text, CAR_PROMPT_TEXT);
    assert.equal(decision.text, '要記住停車位置嗎？');
    assert.equal(decision.accept, '記');
    assert.equal(decision.dismiss, '不用');
    assert.equal(decision.notify, undefined);
  });

  test('switching to car before the hold ends changes the decision', () => {
    const tracker = createTransitionTracker({ vehicleType: 'motorcycle' });
    tracker.onActivity('ON_BICYCLE', T0);
    tracker.onActivity('WALKING', T0);
    tracker.setVehicleType('car');
    const decision = tracker.tick(T0 + STOP_HOLD_MS);
    assert.equal(decision.type, 'prompt');
    assert.equal(decision.text, '要記住停車位置嗎？');
  });
});

describe('web speed fallback', () => {
  test('a fast stretch then a two-minute stop pins a motorcycle', () => {
    const tracker = createTransitionTracker({ vehicleType: 'motorcycle' });
    assert.equal(tracker.onSpeed(3.2, T0), null);
    assert.equal(tracker.getPhase(), 'riding');
    assert.equal(tracker.onSpeed(0.2, T0 + MIN), null);
    const decision = tracker.onSpeed(0.1, T0 + MIN + STOP_HOLD_MS);
    assert.equal(decision.type, 'auto-pin');
  });

  test('speeding up during the hold cancels it', () => {
    const tracker = createTransitionTracker({ vehicleType: 'car' });
    tracker.onSpeed(4, T0);
    tracker.onSpeed(0, T0 + 1000);
    tracker.onSpeed(3, T0 + 1000 + 20 * 1000);
    assert.equal(tracker.tick(T0 + 10 * MIN), null);
    assert.equal(tracker.getPhase(), 'riding');
  });

  test('unknown speed does not invent a ride', () => {
    const tracker = createTransitionTracker({ vehicleType: 'motorcycle' });
    assert.equal(tracker.onSpeed(null, T0), null);
    assert.equal(tracker.onSpeed(Number.NaN, T0 + STOP_HOLD_MS), null);
    assert.equal(tracker.getPhase(), 'idle');
  });
});

describe('battery policy', () => {
  test('trail recording is trip-only and, on the web, foreground-only', () => {
    assert.equal(trailShouldRun({ phase: 'idle', visible: true, native: false }), false);
    assert.equal(trailShouldRun({ phase: 'riding', visible: true, native: false }), true);
    assert.equal(trailShouldRun({ phase: 'pending-stop', visible: true, native: false }), true);
    assert.equal(trailShouldRun({ phase: 'riding', visible: false, native: false }), false);
    assert.equal(trailShouldRun({ phase: 'riding', visible: true, native: true }), false);
    assert.equal(trailShouldRun({ phase: 'pending-stop', visible: false, native: true }), false);
  });

  test('high accuracy is only the single pin reading', () => {
    assert.deepEqual(samplePolicy('pin'), {
      priority: 'high',
      single: true,
      intervalMs: 0,
      maxBatchDelayMs: 0,
    });
    const trail = samplePolicy('trail');
    assert.equal(trail.priority, 'balanced');
    assert.equal(trail.single, false);
    assert.equal(trail.intervalMs, 60 * 1000);
    assert.equal(trail.maxBatchDelayMs, 3 * 60 * 1000);
  });
});
