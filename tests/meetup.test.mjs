import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  LEAD_MS,
  normalizeReturnTime,
  planMeetupReminder,
  formatCountdown,
  createMeetupScheduler,
} from '../js/meetup.js';

function at(y, m, d, h, min) {
  return new Date(y, m - 1, d, h, min, 0, 0).getTime();
}

describe('normalizeReturnTime', () => {
  test('blank stays blank and valid', () => {
    assert.deepEqual(normalizeReturnTime(''), { ok: true, value: '' });
    assert.deepEqual(normalizeReturnTime('   '), { ok: true, value: '' });
  });

  test('accepts 14:30, 1430 and 9:05', () => {
    assert.deepEqual(normalizeReturnTime('14:30'), { ok: true, value: '14:30' });
    assert.deepEqual(normalizeReturnTime('1430'), { ok: true, value: '14:30' });
    assert.deepEqual(normalizeReturnTime('9:05'), { ok: true, value: '09:05' });
  });

  test('accepts other 24-hour forms', () => {
    assert.deepEqual(normalizeReturnTime('905'), { ok: true, value: '09:05' });
    assert.deepEqual(normalizeReturnTime('9'), { ok: true, value: '09:00' });
    assert.deepEqual(normalizeReturnTime('00:00'), { ok: true, value: '00:00' });
    assert.deepEqual(normalizeReturnTime('23:59'), { ok: true, value: '23:59' });
    assert.deepEqual(normalizeReturnTime(' 14：30 '), { ok: true, value: '14:30' });
  });

  test('rejects invalid times without inventing a value', () => {
    for (const raw of ['24:00', '1460', '25:00', 'abc', '14:30pm', '99']) {
      assert.deepEqual(normalizeReturnTime(raw), { ok: false, value: '' }, raw);
    }
  });
});

describe('planMeetupReminder', () => {
  test('schedules 15 minutes before a later meetup today', () => {
    const plan = planMeetupReminder('14:30', at(2026, 11, 11, 14, 0));
    assert.equal(plan.fireNow, false);
    assert.equal(plan.delayMs, 15 * 60 * 1000);
    assert.equal(plan.delayMs, LEAD_MS);
    assert.equal(new Date(plan.meetupAt).getHours(), 14);
    assert.equal(new Date(plan.meetupAt).getMinutes(), 30);
  });

  test('fires immediately inside the 15-minute window', () => {
    const plan = planMeetupReminder('14:30', at(2026, 11, 11, 14, 20));
    assert.equal(plan.fireNow, true);
    assert.ok(plan.remindAt <= at(2026, 11, 11, 14, 20));
    assert.ok(plan.meetupAt > at(2026, 11, 11, 14, 20));
  });

  test('skips a meetup that already passed and is not soon again', () => {
    assert.equal(planMeetupReminder('09:00', at(2026, 11, 11, 10, 0)), null);
  });

  test('uses tomorrow when that next time is still soon', () => {
    const plan = planMeetupReminder('00:10', at(2026, 11, 11, 23, 50));
    assert.equal(plan.fireNow, false);
    assert.equal(plan.delayMs, 5 * 60 * 1000);
    assert.equal(new Date(plan.meetupAt).getDate(), 12);
  });

  test('fires now when tomorrow is soon and the lead time already started', () => {
    const plan = planMeetupReminder('00:10', at(2026, 11, 11, 23, 58));
    assert.equal(plan.fireNow, true);
  });
});

describe('formatCountdown', () => {
  test('reads hours and minutes until the meeting', () => {
    const now = at(2026, 12, 2, 13, 0);
    const meetup = at(2026, 12, 2, 14, 30);
    assert.equal(formatCountdown(meetup, now), '還有 1 小時 30 分');
    assert.equal(formatCountdown(now + 10 * 60 * 1000, now), '還有 10 分');
    assert.equal(formatCountdown(now - 1000, now), '已到集合時間');
  });
});

describe('meetup reminder timer', () => {
  function harness(input) {
    const clock = { now: at(2026, 11, 11, 14, 0) };
    const pending = [];
    const events = [];
    const current = { ...input };
    const scheduler = createMeetupScheduler({
      now: () => clock.now,
      setTimeout(fn, ms) {
        const item = { fn, ms, cleared: false };
        pending.push(item);
        return item;
      },
      clearTimeout(item) { if (item) item.cleared = true; },
      getInput: () => (current.time ? { id: current.id, time: current.time } : null),
      onFire: (live) => { events.push(live.time); },
    });
    return {
      clock, pending, events, current, scheduler,
      flush() {
        const due = pending.filter((item) => !item.cleared);
        pending.length = 0;
        due.forEach((item) => item.fn());
      },
    };
  }

  test('fires once on the fake timer and not again', () => {
    const box = harness({ id: 'meet-1', time: '14:30' });
    assert.equal(box.scheduler.sync(), 'scheduled');
    assert.equal(box.pending.length, 1);
    assert.equal(box.pending[0].ms, 15 * 60 * 1000);
    box.clock.now = at(2026, 11, 11, 14, 15);
    box.flush();
    assert.deepEqual(box.events, ['14:30']);
    assert.equal(box.scheduler.sync(), 'already');
    assert.equal(box.pending.length, 0);
  });

  test('clear drops the timer so it does not fire', () => {
    const box = harness({ id: 'meet-1', time: '14:30' });
    box.scheduler.sync();
    box.scheduler.clear();
    box.flush();
    assert.deepEqual(box.events, []);
  });

  test('changing the time drops the old timer', () => {
    const box = harness({ id: 'meet-1', time: '14:30' });
    box.scheduler.sync();
    box.current.time = '16:00';
    box.flush();
    assert.deepEqual(box.events, []);
    box.clock.now = at(2026, 11, 11, 15, 0);
    assert.equal(box.scheduler.sync(), 'scheduled');
    assert.equal(box.pending.filter((item) => !item.cleared).at(-1).ms, 45 * 60 * 1000);
  });
});
