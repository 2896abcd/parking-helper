import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  CAR_PROMPT_TEXT,
  WALK_CONFIRM_MS,
  STILL_CONFIRM_MS,
  createTransitionTracker,
  createStopCapture,
  trailShouldRun,
  samplePolicy,
} from '../js/activity-transition.js';

const T0 = Date.parse('2026-12-02T18:00:00+08:00');
const MIN = 60 * 1000;

function assertPrompt(decision, at) {
  assert.equal(decision.type, 'prompt');
  assert.equal(decision.text, CAR_PROMPT_TEXT);
  assert.equal(decision.text, '要記住停車位置嗎？');
  assert.equal(decision.accept, '記');
  assert.equal(decision.dismiss, '不用');
  assert.equal(decision.detectedAt, at);
  assert.equal(decision.vehicle, undefined);
  assert.equal(decision.notify, undefined);
}

describe('red light does not ask', () => {
  test('still for 30, 90 and 150 seconds stays quiet', () => {
    const tracker = createTransitionTracker();
    assert.equal(tracker.onActivity('IN_VEHICLE', T0).type, 'ride-started');
    const rest = tracker.onActivity('STILL', T0 + 1000);
    assert.equal(rest.type, 'rest');
    assert.equal(rest.detectedAt, T0 + 1000);
    for (const seconds of [30, 90, 150]) {
      assert.equal(tracker.tick(T0 + 1000 + seconds * 1000), null, String(seconds));
      assert.equal(tracker.getPhase(), 'pending-still');
    }
  });

  test('speed near zero for those same waits stays quiet', () => {
    const tracker = createTransitionTracker();
    tracker.onSpeed(4, T0);
    assert.equal(tracker.onSpeed(0, T0 + 1000).type, 'rest');
    for (const seconds of [30, 90, 150]) {
      assert.equal(tracker.onSpeed(0.2, T0 + 1000 + seconds * 1000), null);
    }
  });
});

describe('dismount then walk', () => {
  test('asks once walking has lasted about 15 seconds, at the rest moment', () => {
    const tracker = createTransitionTracker();
    tracker.onActivity('IN_VEHICLE', T0);
    const restAt = T0 + 2000;
    assert.equal(tracker.onActivity('WALKING', restAt).type, 'rest');
    assert.equal(tracker.onActivity('WALKING', restAt + WALK_CONFIRM_MS - 1000), null);
    const decision = tracker.tick(restAt + WALK_CONFIRM_MS);
    assertPrompt(decision, restAt);
    assert.equal(WALK_CONFIRM_MS, 15 * 1000);
  });

  test('web walking speed uses the same 15 seconds', () => {
    const tracker = createTransitionTracker();
    tracker.onSpeed(3.2, T0);
    const restAt = T0 + 1000;
    assert.equal(tracker.onSpeed(1.2, restAt).type, 'rest');
    assert.equal(tracker.onSpeed(1.4, restAt + 10 * 1000), null);
    const decision = tracker.onSpeed(1.3, restAt + WALK_CONFIRM_MS);
    assertPrompt(decision, restAt);
  });

  test('leaving the vehicle without walking does not ask at 15 seconds', () => {
    const tracker = createTransitionTracker();
    tracker.onActivity('ON_BICYCLE', T0);
    assert.equal(tracker.onActivity('EXIT_ON_BICYCLE', T0 + 1000).type, 'rest');
    assert.equal(tracker.tick(T0 + 1000 + WALK_CONFIRM_MS), null);
    assert.equal(tracker.getPhase(), 'pending-still');
  });
});

describe('sitting still after parking', () => {
  test('asks after three minutes and keeps the rest time', () => {
    const tracker = createTransitionTracker();
    tracker.onActivity('IN_VEHICLE', T0);
    const restAt = T0 + 4000;
    tracker.onActivity('STILL', restAt);
    assert.equal(tracker.tick(restAt + STILL_CONFIRM_MS - 1), null);
    const decision = tracker.tick(restAt + STILL_CONFIRM_MS);
    assertPrompt(decision, restAt);
    assert.equal(STILL_CONFIRM_MS, 3 * 60 * 1000);
  });
});

describe('riding again cancels the wait', () => {
  test('a return to the vehicle during the walk wait asks nothing', () => {
    const tracker = createTransitionTracker();
    tracker.onActivity('IN_VEHICLE', T0);
    tracker.onActivity('WALKING', T0 + 1000);
    const cancel = tracker.onActivity('IN_VEHICLE', T0 + 8000);
    assert.equal(cancel.type, 'cancel-prompt');
    assert.equal(tracker.getPhase(), 'riding');
    assert.equal(tracker.tick(T0 + 1000 + WALK_CONFIRM_MS), null);
  });

  test('speed picking up during a red light cancels the long wait', () => {
    const tracker = createTransitionTracker();
    tracker.onSpeed(4, T0);
    tracker.onSpeed(0, T0 + 1000);
    assert.equal(tracker.onSpeed(3, T0 + 90 * 1000).type, 'cancel-prompt');
    assert.equal(tracker.tick(T0 + 1000 + STILL_CONFIRM_MS), null);
    assert.equal(tracker.getPhase(), 'riding');
  });

  test('walking with no ride before it does nothing', () => {
    const tracker = createTransitionTracker();
    assert.equal(tracker.onActivity('WALKING', T0), null);
    assert.equal(tracker.onActivity('STILL', T0 + MIN), null);
    assert.equal(tracker.onSpeed(null, T0), null);
    assert.equal(tracker.getPhase(), 'idle');
  });
});

describe('stop location stays the detection fix', () => {
  test('記 returns the stop fix even if the tap is minutes later', () => {
    const capture = createStopCapture();
    capture.begin(T0);
    capture.offer({ lat: 25.033, lng: 121.565, accuracy: 8, speed: 0, t: T0 }, T0);
    capture.offer({ lat: 25.04, lng: 121.57, accuracy: 6, speed: 1.4, t: T0 + 2 * MIN }, T0 + 2 * MIN);
    const saved = capture.accept();
    assert.equal(saved.lat, 25.033);
    assert.equal(saved.lng, 121.565);
    assert.equal(capture.current(), null);
  });

  test('a still, more accurate fix within 8 seconds can replace the first', () => {
    const capture = createStopCapture();
    capture.begin(T0);
    capture.offer({ lat: 25.033, lng: 121.565, accuracy: 40, speed: 0.4, t: T0 - 1000 }, T0);
    capture.offer({ lat: 25.0332, lng: 121.5652, accuracy: 6, speed: 0.1, t: T0 + 3000 }, T0 + 4000);
    assert.equal(capture.current().lat, 25.0332);
    assert.equal(capture.current().accuracy, 6);
  });

  test('a walking fix does not replace the stop, and neither does a late still fix', () => {
    const capture = createStopCapture();
    capture.begin(T0);
    capture.offer({ lat: 25.01, lng: 121.5, accuracy: 12, speed: 0, t: T0 }, T0);
    capture.offer({ lat: 25.02, lng: 121.51, accuracy: 5, speed: 1.6, t: T0 + 2000 }, T0 + 2000);
    capture.offer({ lat: 25.03, lng: 121.52, accuracy: 5, speed: 0, t: T0 + 20000 }, T0 + 20000);
    assert.equal(capture.accept().lat, 25.01);
  });

  test('a moving sample from before the stop is ignored', () => {
    const capture = createStopCapture();
    capture.begin(T0);
    capture.offer({ lat: 25.0, lng: 121.4, accuracy: 15, speed: 8, t: T0 - 20000 }, T0);
    assert.equal(capture.current(), null);
    capture.offer({ lat: 25.011, lng: 121.501, accuracy: 9, speed: null, t: T0 + 1000 }, T0 + 1000);
    assert.equal(capture.accept().lat, 25.011);
  });

  test('不用 drops the fix so a later tap cannot save it', () => {
    const capture = createStopCapture();
    capture.begin(T0);
    capture.offer({ lat: 25.02, lng: 121.5, accuracy: 10, speed: 0, t: T0 }, T0);
    capture.dismiss();
    assert.equal(capture.accept(), null);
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
