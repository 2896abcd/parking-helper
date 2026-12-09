import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  INTERVAL_MS,
  RETENTION_MS,
  LOOKUP_TOLERANCE_MS,
  PRESETS_MIN,
  pruneTrail,
  ingestSamples,
  lookupMinutesAgo,
  parseRewindMinutes,
} from '../js/rewind-buffer.js';

const MIN = 60 * 1000;
const T = Date.parse('2026-12-02T12:00:00+08:00');

function point(minutesAgo, extra = {}) {
  return {
    t: T - minutesAgo * MIN,
    lat: 25.03 + minutesAgo / 1000,
    lng: 121.56,
    accuracy: 30,
    ...extra,
  };
}

describe('rewind buffer constants', () => {
  test('records every minute, keeps two hours, offers four fixed jumps', () => {
    assert.equal(INTERVAL_MS, 60 * 1000);
    assert.equal(RETENTION_MS, 2 * 60 * 60 * 1000);
    assert.deepEqual(PRESETS_MIN, [5, 10, 15, 30]);
    assert.equal(LOOKUP_TOLERANCE_MS, 90 * 1000);
  });
});

describe('parseRewindMinutes', () => {
  test('keeps a whole minute from 1 to 120, including the presets', () => {
    assert.equal(parseRewindMinutes('1'), 1);
    assert.equal(parseRewindMinutes('18'), 18);
    assert.equal(parseRewindMinutes(' 24 '), 24);
    assert.equal(parseRewindMinutes('018'), 18);
    assert.equal(parseRewindMinutes('120'), 120);
    assert.equal(parseRewindMinutes('5'), 5);
    assert.equal(parseRewindMinutes('30'), 30);
  });

  test('rejects blank, decimals, words, and minutes outside two hours', () => {
    for (const raw of ['', '   ', '0', '121', '18.5', '18分', '十八', '1e2', '-5', '12 0']) {
      assert.equal(parseRewindMinutes(raw), null, raw);
    }
  });
});

describe('pruneTrail', () => {
  test('deletes points older than two hours and keeps the rest', () => {
    const points = [
      point(121),
      point(120),
      point(119),
      point(1),
      point(0),
    ];
    const kept = pruneTrail(points, T);
    assert.deepEqual(kept.map((item) => item.t), [
      T - 120 * MIN,
      T - 119 * MIN,
      T - 1 * MIN,
      T,
    ]);
  });

  test('drops invalid points and points too far in the future', () => {
    const kept = pruneTrail([
      { t: T, lat: 25, lng: 121 },
      { t: T, lat: 999, lng: 121 },
      { t: 'nope', lat: 25, lng: 121 },
      null,
      { t: T + 3 * MIN, lat: 25, lng: 121 },
    ], T);
    assert.equal(kept.length, 1);
    assert.equal(kept[0].t, T);
    assert.equal(kept[0].accuracy, null);
  });
});

describe('ingestSamples', () => {
  test('keeps one sample per minute, the later one, then prunes', () => {
    const first = { t: T - 10 * MIN, lat: 25.01, lng: 121.5, accuracy: 40 };
    const later = { t: T - 10 * MIN + 20 * 1000, lat: 25.02, lng: 121.51, accuracy: 20 };
    const old = point(180);
    const kept = ingestSamples([first, old], [later, point(3)], T);
    const ten = kept.find((item) => Math.abs(item.t - (T - 10 * MIN + 20 * 1000)) < 1000);
    assert.ok(ten);
    assert.equal(ten.lat, 25.02);
    assert.equal(kept.some((item) => item.lat === 25.01), false);
    assert.equal(kept.some((item) => item.t === T - 180 * MIN), false);
    assert.equal(kept.some((item) => item.t === T - 3 * MIN), true);
  });

  test('a fused batch collapses into the same minute buckets', () => {
    const batch = [0, 15, 40, 70].map((sec) => ({
      t: T - 5 * MIN + sec * 1000,
      lat: 25,
      lng: 121,
      accuracy: 25,
    }));
    const kept = ingestSamples([], batch, T);
    assert.equal(kept.length, 2);
  });
});

describe('lookupMinutesAgo', () => {
  test('jumps to the sample closest to each preset', () => {
    const points = [];
    for (let i = 0; i <= 40; i += 1) points.push(point(i));
    PRESETS_MIN.forEach((minutes) => {
      const found = lookupMinutesAgo(points, minutes, T);
      assert.equal(found.t, T - minutes * MIN);
    });
  });

  test('returns null when that stretch was not recorded', () => {
    const points = [point(1), point(2), point(40)];
    assert.equal(lookupMinutesAgo(points, 15, T), null);
  });

  test('does not use a sample that prune already deleted', () => {
    const points = [point(130), point(4)];
    assert.equal(lookupMinutesAgo(points, 130, T), null);
    assert.equal(lookupMinutesAgo(points, 5, T).t, T - 4 * MIN);
  });

  test('an equal gap prefers the earlier sample', () => {
    const earlier = { t: T - 10 * MIN - 20 * 1000, lat: 25.1, lng: 121.1, accuracy: 10 };
    const later = { t: T - 10 * MIN + 20 * 1000, lat: 25.2, lng: 121.2, accuracy: 10 };
    const found = lookupMinutesAgo([later, earlier], 10, T);
    assert.equal(found.lat, 25.1);
  });

  test('empty trail looks up as nothing', () => {
    assert.equal(lookupMinutesAgo([], 5, T), null);
    assert.equal(lookupMinutesAgo(null, 5, T), null);
  });
});
