import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  PERMIT_OK,
  summarizePermits,
  nextPermitAction,
  clearRecordPlan,
} from '../js/permits.js';

const allOn = {
  location: true,
  background: true,
  activity: true,
  notifications: true,
  popup: true,
  fullscreen: true,
  battery: true,
};

describe('permission card', () => {
  test('all granted is a green done state with no button action', () => {
    const summary = summarizePermits(allOn);
    assert.equal(summary.allGranted, true);
    assert.equal(summary.headline, PERMIT_OK);
    assert.equal(summary.headline, '✅ 已全部允許');
    assert.equal(summary.hint, '');
    assert.equal(summary.action, null);
    assert.equal(summary.items.every((item) => item.granted), true);
  });

  test('a missing runtime permission is requested before anything else', () => {
    const summary = summarizePermits({ ...allOn, notifications: false, battery: false });
    assert.equal(summary.allGranted, false);
    assert.deepEqual(summary.action, { id: 'notifications', kind: 'request' });
    assert.match(summary.hint, /通知/);
    assert.match(summary.hint, /電池不限制/);
    assert.match(summary.hint, /請允許位置/);
    assert.match(summary.hint, /否則鎖屏後問不到/);
    assert.match(summary.hint, /請到設定打開/);
  });

  test('a permanently denied permission opens the app settings', () => {
    const summary = summarizePermits({
      ...allOn,
      activity: false,
      activityBlocked: true,
    });
    assert.deepEqual(summary.action, { id: 'activity', kind: 'settings' });
  });

  test('only the battery exemption is left when every permission is on', () => {
    const summary = summarizePermits({ ...allOn, battery: false });
    assert.deepEqual(summary.action, { id: 'battery', kind: 'battery' });
    assert.equal(summary.items.find((item) => item.id === 'location').granted, true);
    assert.equal(summary.items.find((item) => item.id === 'battery').granted, false);
  });

  test('a missing pop-up channel opens that channel’s settings', () => {
    const summary = summarizePermits({ ...allOn, popup: false });
    assert.equal(summary.allGranted, false);
    assert.deepEqual(summary.action, { id: 'popup', kind: 'popup' });
    assert.match(summary.hint, /彈出通知/);
  });

  test('a missing full-screen reminder opens its own settings page', () => {
    const summary = summarizePermits({ ...allOn, fullscreen: false });
    assert.equal(summary.allGranted, false);
    assert.deepEqual(summary.action, { id: 'fullscreen', kind: 'fullscreen' });
    assert.match(summary.hint, /全螢幕通知/);
  });

  test('background location is its own row after ordinary location', () => {
    const summary = summarizePermits({ ...allOn, background: false });
    assert.deepEqual(summary.action, { id: 'background', kind: 'request' });
    const ids = summary.items.map((item) => item.id);
    assert.ok(ids.indexOf('location') < ids.indexOf('background'));
  });
});

describe('clear the saved record', () => {
  test('the main clear button asks the set question and stays off when empty', () => {
    assert.deepEqual(clearRecordPlan(false), {
      enabled: false,
      confirm: '確定要清除停車記錄嗎？',
    });
    assert.equal(clearRecordPlan(true).enabled, true);
    assert.equal(clearRecordPlan(true).confirm, '確定要清除停車記錄嗎？');
  });
});

describe('next action helper', () => {
  test('nothing to do when every row is granted', () => {
    assert.equal(nextPermitAction([
      { id: 'location', granted: true },
      { id: 'battery', granted: true },
    ]), null);
  });
});
