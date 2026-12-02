/**
 * Meeting point return time.
 * Blank is allowed. Accepted forms become HH:MM.
 * Invalid input is rejected and does not invent a time.
 */

export const LEAD_MS = 15 * 60 * 1000;
/** After today's clock time has passed, only roll to tomorrow when it is this close. */
export const TOMORROW_SOON_MS = 30 * 60 * 1000;

export function normalizeReturnTime(raw) {
  const text = String(raw == null ? '' : raw).trim().replace(/：/g, ':').replace(/\s+/g, '');
  if (!text) return { ok: true, value: '' };
  let hours;
  let minutes;
  const colon = text.match(/^(\d{1,2}):(\d{2})$/);
  if (colon) {
    hours = Number(colon[1]);
    minutes = Number(colon[2]);
  } else if (/^\d{1,4}$/.test(text)) {
    if (text.length <= 2) {
      hours = Number(text);
      minutes = 0;
    } else if (text.length === 3) {
      hours = Number(text.slice(0, 1));
      minutes = Number(text.slice(1));
    } else {
      hours = Number(text.slice(0, 2));
      minutes = Number(text.slice(2));
    }
  } else {
    return { ok: false, value: '' };
  }
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return { ok: false, value: '' };
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return { ok: false, value: '' };
  const hh = String(hours).padStart(2, '0');
  const mm = String(minutes).padStart(2, '0');
  return { ok: true, value: `${hh}:${mm}` };
}

function clockOn(nowMs, dayOffset, hours, minutes) {
  const now = new Date(nowMs);
  return new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + dayOffset,
    hours,
    minutes,
    0,
    0,
  ).getTime();
}

/**
 * Plan the 15-minute lead before the next return time.
 * A later time today is always armed. A time that already passed
 * today is armed for tomorrow only when that meeting is soon.
 */
export function planMeetupReminder(raw, nowMs) {
  const parsed = normalizeReturnTime(raw);
  if (!parsed.ok || !parsed.value) return null;
  const [hours, minutes] = parsed.value.split(':').map((part) => Number(part));
  const at = Number(nowMs);
  if (!Number.isFinite(at)) return null;
  let meetupAt = clockOn(at, 0, hours, minutes);
  if (meetupAt <= at) {
    const tomorrow = clockOn(at, 1, hours, minutes);
    if (tomorrow - at > TOMORROW_SOON_MS) return null;
    meetupAt = tomorrow;
  }
  const remindAt = meetupAt - LEAD_MS;
  const delayMs = Math.max(0, remindAt - at);
  return {
    meetupAt,
    remindAt,
    delayMs,
    fireNow: at >= remindAt && at < meetupAt,
  };
}

export function formatCountdown(meetupAt, nowMs) {
  const ms = Number(meetupAt) - Number(nowMs);
  if (!Number.isFinite(ms)) return '';
  if (ms <= 0) return '已到集合時間';
  const totalMin = Math.floor(ms / 60000);
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hours > 0 && mins > 0) return `還有 ${hours} 小時 ${mins} 分`;
  if (hours > 0) return `還有 ${hours} 小時`;
  if (totalMin > 0) return `還有 ${totalMin} 分`;
  return '不到 1 分鐘';
}

export function meetupKey(id, time, meetupAt) {
  return `${id || ''}|${time || ''}|${meetupAt || ''}`;
}

/**
 * One reminder per meeting. Changing the time drops the previous timer.
 * `getInput()` returns { id, time } or null.
 */
export function createMeetupScheduler({ now, setTimeout, clearTimeout, getInput, onFire }) {
  let timer = null;
  let armedKey = '';
  let firedKey = '';

  function clear() {
    if (timer) clearTimeout(timer);
    timer = null;
    armedKey = '';
  }

  function fire(input, plan) {
    firedKey = meetupKey(input.id, input.time, plan.meetupAt);
    onFire(input, plan);
  }

  function sync() {
    const input = getInput() || null;
    if (!input || !input.time) {
      clear();
      return 'idle';
    }
    const plan = planMeetupReminder(input.time, now());
    if (!plan) {
      clear();
      return 'none';
    }
    const key = meetupKey(input.id, input.time, plan.meetupAt);
    if (firedKey === key) return 'already';
    if (plan.fireNow) {
      clear();
      fire(input, plan);
      return 'fired';
    }
    if (armedKey === key && timer) return 'scheduled';
    clear();
    armedKey = key;
    const expectedId = input.id;
    const expectedTime = input.time;
    timer = setTimeout(() => {
      timer = null;
      armedKey = '';
      const live = getInput() || null;
      if (!live || live.id !== expectedId || live.time !== expectedTime) return;
      const again = planMeetupReminder(live.time, now());
      if (!again) return;
      const liveKey = meetupKey(live.id, live.time, again.meetupAt);
      if (firedKey === liveKey) return;
      if (again.fireNow || again.delayMs === 0) {
        fire(live, again);
        return;
      }
      sync();
    }, plan.delayMs);
    return 'scheduled';
  }

  return { sync, clear, getFiredKey: () => firedKey };
}
