import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  CAR_PROMPT_TEXT,
  PARK_REMIND_MS,
  ARRIVAL_CLEAR_METERS,
  ARRIVAL_LEAVE_METERS,
  ARRIVAL_COOLDOWN_MS,
  ARRIVAL_LEAVE_HOLD_MS,
  createTransitionTracker,
  createStopCapture,
  stepArrivalWatch,
  snoozeArrivalWatch,
  isFreshStop,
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

describe('three minutes after parking, ask out loud', () => {
  test('the wait is three minutes for a walk or a full stop', () => {
    assert.equal(PARK_REMIND_MS, 3 * 60 * 1000);
  });

  test('still for 30 and 90 seconds stays quiet, then asks at three minutes', () => {
    const tracker = createTransitionTracker();
    assert.equal(tracker.onActivity('IN_VEHICLE', T0).type, 'ride-started');
    const restAt = T0 + 1000;
    const rest = tracker.onActivity('STILL', restAt);
    assert.equal(rest.type, 'rest');
    assert.equal(rest.detectedAt, restAt);
    assert.equal(tracker.tick(restAt + 30 * 1000), null);
    assert.equal(tracker.tick(restAt + 90 * 1000), null);
    assert.equal(tracker.tick(restAt + 2 * 60 * 1000), null);
    assert.equal(tracker.getPhase(), 'pending-stop');
    const decision = tracker.tick(restAt + PARK_REMIND_MS);
    assertPrompt(decision, restAt);
  });

  test('walking off also asks at three minutes, using the rest moment', () => {
    const tracker = createTransitionTracker();
    tracker.onSpeed(3.2, T0);
    const restAt = T0 + 2000;
    assert.equal(tracker.onSpeed(1.2, restAt).type, 'rest');
    assert.equal(tracker.onActivity('WALKING', restAt + 30 * 1000), null);
    const decision = tracker.tick(restAt + PARK_REMIND_MS);
    assertPrompt(decision, restAt);
  });

  test('leaving the vehicle without a foot event uses the same three minutes', () => {
    const tracker = createTransitionTracker();
    tracker.onActivity('ON_BICYCLE', T0);
    const restAt = T0 + 1000;
    assert.equal(tracker.onActivity('EXIT_ON_BICYCLE', restAt).type, 'rest');
    assert.equal(tracker.tick(restAt + 90 * 1000), null);
    assertPrompt(tracker.tick(restAt + PARK_REMIND_MS), restAt);
  });
});

describe('riding again cancels the wait', () => {
  test('a return to the vehicle before three minutes asks nothing', () => {
    const tracker = createTransitionTracker();
    tracker.onActivity('IN_VEHICLE', T0);
    tracker.onActivity('WALKING', T0 + 1000);
    const cancel = tracker.onActivity('IN_VEHICLE', T0 + 90 * 1000);
    assert.equal(cancel.type, 'cancel-prompt');
    assert.equal(tracker.getPhase(), 'riding');
    assert.equal(tracker.tick(T0 + 1000 + PARK_REMIND_MS), null);
  });

  test('speed picking up during a stop cancels', () => {
    const tracker = createTransitionTracker();
    tracker.onSpeed(4, T0);
    tracker.onSpeed(0, T0 + 1000);
    assert.equal(tracker.onSpeed(3, T0 + 60 * 1000).type, 'cancel-prompt');
    assert.equal(tracker.tick(T0 + 1000 + PARK_REMIND_MS), null);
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

describe('clear the card only after leaving and coming back', () => {
  const savedAt = T0;

  test('standing on the spot just after saving asks nothing', () => {
    const first = stepArrivalWatch(
      { id: 'pin', since: savedAt, left: false },
      { meters: 8, now: savedAt + 60 * 1000 },
    );
    assert.equal(first.offer, false);
    assert.equal(first.watch.left, false);
  });

  test('a short jump outside does not count as leaving', () => {
    const stepped = stepArrivalWatch(
      { id: 'pin', since: savedAt, left: false },
      { meters: ARRIVAL_LEAVE_METERS + 5, now: savedAt + 10 * 1000 },
    );
    assert.equal(stepped.watch.left, false);
    assert.equal(stepped.offer, false);
  });

  test('coming back asks only after a real departure and the cooldown', () => {
    let watch = { id: 'pin', since: savedAt, left: false, outsideSince: 0, snoozed: false, prompted: false };
    const leftAt = savedAt + 4 * 60 * 1000;
    watch = stepArrivalWatch(watch, { meters: 120, now: leftAt }).watch;
    watch = stepArrivalWatch(watch, {
      meters: 120,
      now: leftAt + ARRIVAL_LEAVE_HOLD_MS,
    }).watch;
    assert.equal(watch.left, true);
    const tooSoon = stepArrivalWatch(watch, { meters: 10, now: savedAt + 2 * 60 * 1000 });
    assert.equal(tooSoon.offer, false);
    const back = stepArrivalWatch(watch, { meters: ARRIVAL_CLEAR_METERS, now: savedAt + ARRIVAL_COOLDOWN_MS + 5 * 60 * 1000 });
    assert.equal(back.offer, true);
    const again = stepArrivalWatch(back.watch, { meters: 10, now: savedAt + ARRIVAL_COOLDOWN_MS + 6 * 60 * 1000 });
    assert.equal(again.offer, false);
  });

  test('先留著 stays quiet until the phone leaves and returns', () => {
    const shown = {
      id: 'pin',
      since: savedAt,
      left: true,
      outsideSince: 0,
      snoozed: false,
      prompted: true,
    };
    const stayed = snoozeArrivalWatch(shown);
    const still = stepArrivalWatch(stayed, { meters: 12, now: savedAt + 10 * 60 * 1000 });
    assert.equal(still.offer, false);
    const away = stepArrivalWatch(still.watch, { meters: 100, now: savedAt + 11 * 60 * 1000 }).watch;
    const gone = stepArrivalWatch(away, { meters: 100, now: savedAt + 11 * 60 * 1000 + ARRIVAL_LEAVE_HOLD_MS }).watch;
    const returned = stepArrivalWatch(gone, { meters: 15, now: savedAt + 20 * 60 * 1000 });
    assert.equal(returned.offer, true);
  });

  test('a stop candidate is fresh for 30 minutes', () => {
    assert.equal(isFreshStop(T0, T0 + 20 * 60 * 1000), true);
    assert.equal(isFreshStop(T0, T0 + 31 * 60 * 1000), false);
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
