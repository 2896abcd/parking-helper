/**
 * What the lock-screen reminder still needs.
 * The native layer reports the real grants; this decides the card and the next tap.
 */

export const PERMIT_ROWS = Object.freeze([
  { id: 'location', label: '位置' },
  { id: 'background', label: '一律允許位置' },
  { id: 'activity', label: '身體活動' },
  { id: 'notifications', label: '通知' },
  { id: 'popup', label: '彈出通知' },
  { id: 'fullscreen', label: '全螢幕通知' },
  { id: 'battery', label: '電池不限制' },
]);

export const PERMIT_OK = '✅ 已全部允許';

/** The settings reminder removed when the live list replaced the static note. */
export const PERMIT_PROMPT = '請允許位置、一律允許位置、身體活動、通知、彈出通知和全螢幕通知，並不要讓電池限制這個 App。否則鎖屏後問不到。';

export function summarizePermits(status) {
  const source = status || {};
  const items = PERMIT_ROWS.map((row) => ({
    id: row.id,
    label: row.label,
    granted: source[row.id] === true,
    blocked: row.id !== 'battery' && source[`${row.id}Blocked`] === true,
  }));
  const missing = items.filter((item) => !item.granted);
  const allGranted = missing.length === 0;
  return {
    items,
    missing,
    allGranted,
    action: nextPermitAction(items),
    headline: allGranted ? PERMIT_OK : '鎖屏也能提醒',
    hint: allGranted ? '' : permitHint(missing),
  };
}

export function nextPermitAction(items) {
  const missing = (items || []).filter((item) => !item.granted);
  if (!missing.length) return null;
  const first = missing[0];
  if (first.id === 'battery') return { id: 'battery', kind: 'battery' };
  if (first.id === 'popup') return { id: 'popup', kind: 'popup' };
  if (first.id === 'fullscreen') return { id: 'fullscreen', kind: 'fullscreen' };
  if (first.blocked) return { id: first.id, kind: 'settings' };
  return { id: first.id, kind: 'request' };
}

export function permitHint(missing) {
  const labels = (missing || []).map((item) => item.label).filter(Boolean);
  if (!labels.length) return '';
  return `${PERMIT_PROMPT}還缺：${labels.join('、')}。請到設定打開。`;
}

/** The main-screen clear control is only usable when a spot is saved. */
export function clearRecordPlan(hasRecord) {
  return {
    enabled: !!hasRecord,
    confirm: '確定要清除停車記錄嗎？',
  };
}
