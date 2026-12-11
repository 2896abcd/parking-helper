/**
 * Locate and search tabs.
 * Recording policy lives in the pure modules. This file only wires the page.
 */

import {
  PRESETS_MIN,
  ingestSamples,
  lookupMinutesAgo,
  parseRewindMinutes,
} from './rewind-buffer.js';
import {
  createTransitionTracker,
  createStopCapture,
  stepArrivalWatch,
  snoozeArrivalWatch,
  isFreshStop,
  trailShouldRun,
  samplePolicy,
} from './activity-transition.js';
import { isWeakFix } from './indoor.js';
import { summarizePermits, clearRecordPlan } from './permits.js';
import {
  normalizeReturnTime,
  planMeetupReminder,
  formatCountdown,
  createMeetupScheduler,
} from './meetup.js';

const TRAIL_KEY = 'parking_trail';
const WATCH_KEY = 'parking_arrival_watch';
const RECENT_STOP_KEY = 'parking_recent_stop';
const MEETUP_KEY = 'parking_meetup';
const PINS_KEY = 'parking_saved_pins';

const tracker = createTransitionTracker();
const stopCapture = createStopCapture();
let nativeMonitor = null;
let webProbeTimer = null;
let webProbeEvery = 0;
let openPromptId = '';
let lastSavedDecisionId = '';
let upgradeStartedFor = '';
let promptState = 'closed';
let arrivalTimer = null;
let offerEarlierPlace = false;
let meetupScheduler = null;
let countdownTimer = null;
let rewindTarget = null;
let searchSelection = null;
let carPromptOpen = false;
const maps = {};
let shownMeetupTime = null;

function $(id) {
  return document.getElementById(id);
}

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const data = JSON.parse(raw);
    return data == null ? fallback : data;
  } catch (err) {
    return fallback;
  }
}

function loadTrail() {
  const data = loadJson(TRAIL_KEY, []);
  return Array.isArray(data) ? data : [];
}

function saveTrail(points) {
  localStorage.setItem(TRAIL_KEY, JSON.stringify(points));
}

function loadMeetup() {
  const data = loadJson(MEETUP_KEY, null);
  if (!data || typeof data !== 'object') {
    return { id: '', time: '', lat: null, lng: null, label: '' };
  }
  return {
    id: data.id || '',
    time: data.time || '',
    lat: Number.isFinite(Number(data.lat)) ? Number(data.lat) : null,
    lng: Number.isFinite(Number(data.lng)) ? Number(data.lng) : null,
    label: data.label || '',
  };
}

function saveMeetup(next) {
  localStorage.setItem(MEETUP_KEY, JSON.stringify(next));
  if (window.STATE && window.STATE.currentRecord && typeof patchRecord === 'function') {
    try {
      patchRecord(window.STATE.currentRecord.id, { meetup_time: next.time || '' });
      window.STATE.currentRecord.meetup_time = next.time || '';
    } catch (err) { /* the meeting still lives in its own store */ }
  }
  renderMeetup();
  if (meetupScheduler) meetupScheduler.sync();
}

function loadPins() {
  const data = loadJson(PINS_KEY, []);
  return Array.isArray(data) ? data : [];
}

function savePins(pins) {
  localStorage.setItem(PINS_KEY, JSON.stringify(pins));
  renderPinList();
}

function formatClock(ts) {
  const date = new Date(Number(ts));
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function googleNavUrl(lat, lng) {
  const platform = typeof mapPlatform === 'function' ? mapPlatform() : 'web';
  if (platform === 'android') return `google.navigation:q=${lat},${lng}&mode=w`;
  return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=walking`;
}

function openExternal(url) {
  const platform = typeof mapPlatform === 'function' ? mapPlatform() : 'web';
  if (platform === 'web') {
    window.open(url, '_blank');
    return;
  }
  window.location.href = url;
}

function openGoogleNav(lat, lng) {
  if (lat == null || lng == null) return;
  openExternal(googleNavUrl(lat, lng));
}

function showTab(name) {
  const search = name === 'search';
  $('panel-locate').classList.toggle('hidden', search);
  $('panel-search').classList.toggle('hidden', !search);
  $('tab-locate').setAttribute('aria-selected', search ? 'false' : 'true');
  $('tab-search').setAttribute('aria-selected', search ? 'true' : 'false');
  if (search) invalidateMap('search-map');
  else invalidateMap('rewind-map');
}

function invalidateMap(id) {
  const box = maps[id];
  if (!box) return;
  setTimeout(() => box.map.invalidateSize(), 60);
}

function mapBox(id) {
  if (!window.L) return null;
  if (maps[id]) return maps[id];
  const el = $(id);
  if (!el) return null;
  const map = window.L.map(el, { zoomControl: true });
  window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap',
  }).addTo(map);
  maps[id] = { map, marker: null };
  return maps[id];
}

function showOnMap(id, lat, lng) {
  const box = mapBox(id);
  if (!box) return;
  const icon = window.L.divIcon({
    className: 'map-pin',
    html: '<span></span>',
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });
  box.map.setView([lat, lng], 17);
  if (box.marker) box.marker.setLatLng([lat, lng]);
  else box.marker = window.L.marker([lat, lng], { icon }).addTo(box.map);
  invalidateMap(id);
}

function renderPinCard() {
  const card = $('last-pin-card');
  const empty = $('no-pin-hint');
  if (!card || !empty || typeof readRecords !== 'function') return;
  const active = readRecords().find(isActiveRecord) || null;
  if (window.STATE) window.STATE.currentRecord = active;
  const clearMain = $('btn-clear-main');
  if (clearMain) clearMain.disabled = !active;
  if (!active) {
    card.classList.add('hidden');
    empty.classList.remove('hidden');
    return;
  }
  card.classList.remove('hidden');
  empty.classList.add('hidden');
  $('pin-card-title').textContent = `📍 已記下 ${formatClock(active.parked_at)}`;
  const parts = [];
  if (active.floor) parts.push(String(active.floor));
  if (active.spot_number) parts.push(`車位 ${active.spot_number}`);
  if (active.address) parts.push(active.address);
  else if (typeof hasCoords === 'function' && hasCoords(active)) {
    parts.push(`${Number(active.latitude).toFixed(5)}, ${Number(active.longitude).toFixed(5)}`);
  } else {
    parts.push('沒有座標');
  }
  $('pin-card-place').textContent = parts.join(' · ');
  const nav = $('btn-nav-back');
  const canNav = typeof hasCoords === 'function' && hasCoords(active);
  nav.classList.toggle('hidden', !canNav);
}

function setIndoorVisible(show) {
  const slot = $('indoor-slot');
  if (!slot) return;
  slot.classList.toggle('hidden', !show);
  if (show) {
    const active = window.STATE && window.STATE.currentRecord;
    const floor = $('inline-floor');
    const spot = $('inline-spot');
    if (floor && active && !floor.value) floor.value = active.floor || '';
    if (spot && active && !spot.value) spot.value = active.spot_number || '';
  }
}

function applyFixAccuracy(accuracy) {
  setIndoorVisible(isWeakFix(accuracy));
}

function rememberSample(pos, at) {
  const sample = {
    t: at || Date.now(),
    lat: pos.coords.latitude,
    lng: pos.coords.longitude,
    accuracy: pos.coords.accuracy,
  };
  saveTrail(ingestSamples(loadTrail(), [sample], sample.t));
}

function positionFrom(sample) {
  if (!sample || !Number.isFinite(Number(sample.lat)) || !Number.isFinite(Number(sample.lng))) return null;
  return {
    coords: {
      latitude: Number(sample.lat),
      longitude: Number(sample.lng),
      accuracy: Number.isFinite(Number(sample.accuracy)) ? Number(sample.accuracy) : null,
      speed: null,
    },
  };
}

function sampleFromPosition(pos, at) {
  if (!pos || !pos.coords) return null;
  return {
    lat: pos.coords.latitude,
    lng: pos.coords.longitude,
    accuracy: pos.coords.accuracy,
    speed: pos.coords.speed,
    t: at || Date.now(),
  };
}

function sampleFromDecision(decision) {
  if (!decision || !Number.isFinite(Number(decision.lat)) || !Number.isFinite(Number(decision.lng))) return null;
  return {
    lat: Number(decision.lat),
    lng: Number(decision.lng),
    accuracy: decision.accuracy,
    speed: decision.speed,
    t: Number(decision.t) || Number(decision.detectedAt) || Date.now(),
  };
}

function ackDecision(id) {
  if (!nativeMonitor || !id) return;
  nativeMonitor.ackDecision({ id }).catch(() => {});
}

function upgradeStopFix() {
  if (!openPromptId || upgradeStartedFor === openPromptId) return;
  if (typeof readParkPosition !== 'function') return;
  const forId = openPromptId;
  upgradeStartedFor = forId;
  readParkPosition().then((pos) => {
    if (openPromptId !== forId) return;
    const sample = sampleFromPosition(pos, Date.now());
    if (sample) stopCapture.offer(sample, Date.now());
  }).catch(() => {});
}

function handleDecision(decision, fallbackPos) {
  if (!decision) return;
  if (decision.type === 'ride-started' || decision.type === 'cancel-prompt') {
    rejectCarPrompt(true);
    syncWebProbe();
    return;
  }
  if (decision.type === 'confirmed-pin') {
    if (decision.id && decision.id === lastSavedDecisionId) return;
    const sample = sampleFromDecision(decision);
    if (!sample) return;
    lastSavedDecisionId = decision.id || '';
    stopCapture.dismiss();
    hideCarPrompt();
    parkHere({
      isPinOptions: true,
      source: 'prompt',
      position: positionFrom(sample),
    });
    ackDecision(decision.id);
    return;
  }
  if (decision.type !== 'prompt' && decision.type !== 'rest') return;
  const detectedAt = Number(decision.detectedAt) || Date.now();
  const nextId = decision.id || `local-${detectedAt}`;
  if (promptState === 'saving') {
    const late = sampleFromDecision(decision) || sampleFromPosition(fallbackPos, Date.now());
    if (late) stopCapture.offer(late, Date.now());
    return;
  }
  const starting = nextId !== openPromptId;
  if (starting) {
    openPromptId = nextId;
    stopCapture.begin(detectedAt);
  }
  const fromPos = sampleFromPosition(fallbackPos, decision.type === 'rest' ? detectedAt : Date.now());
  const fromDecision = sampleFromDecision(decision);
  if (fromPos) stopCapture.offer(fromPos, Date.now());
  if (fromDecision) stopCapture.offer(fromDecision, Date.now());
  if (decision.lat != null && decision.lng != null && (decision.type === 'rest' || decision.type === 'prompt')) {
    noteRecentStop({
      lat: decision.lat,
      lng: decision.lng,
      detectedAt: detectedAt,
    });
  }
  if (decision.type === 'prompt') openCarPrompt();
  if (!nativeMonitor && starting) upgradeStopFix();
  syncWebProbe();
}

function openCarPrompt() {
  if (carPromptOpen) return;
  carPromptOpen = true;
  promptState = 'open';
  const modal = $('car-prompt-modal');
  if (modal) modal.classList.remove('hidden');
}

function hideCarPrompt() {
  carPromptOpen = false;
  const modal = $('car-prompt-modal');
  if (modal) modal.classList.add('hidden');
}

function rejectCarPrompt(quiet) {
  const id = openPromptId;
  promptState = 'closed';
  openPromptId = '';
  hideCarPrompt();
  stopCapture.dismiss();
  ackDecision(id);
  if (!quiet) showToast('沒有記下', 'info');
}

function closeCarPrompt() {
  rejectCarPrompt(false);
}

async function acceptCarPrompt() {
  if (promptState === 'saving') return;
  promptState = 'saving';
  const id = openPromptId;
  hideCarPrompt();
  const started = Date.now();
  while (!stopCapture.current() && Date.now() - started < 8000) {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  const saved = stopCapture.accept();
  if (!saved) {
    openPromptId = '';
    promptState = 'closed';
    ackDecision(id);
    showToast('沒有抓到停車當下的位置', 'warning');
    return;
  }
  lastSavedDecisionId = id;
  openPromptId = '';
  promptState = 'closed';
  await parkHere({
    isPinOptions: true,
    source: 'prompt',
    position: positionFrom(saved),
  });
  ackDecision(id);
}

function onWebFix(pos) {
  const now = Date.now();
  const before = tracker.getPhase();
  const speed = pos && pos.coords ? pos.coords.speed : null;
  const decision = tracker.onSpeed(speed, now);
  const after = tracker.getPhase();
  const watching = before === 'riding' || after === 'riding'
    || String(before).startsWith('pending') || String(after).startsWith('pending');
  if (watching) rememberSample(pos, now);
  if (pos && pos.coords) applyFixAccuracy(pos.coords.accuracy);
  handleDecision(decision, pos);
}

function syncWebProbe() {
  const visible = document.visibilityState === 'visible';
  const wantProbe = visible && !nativeMonitor && navigator.geolocation;
  const phase = tracker.getPhase();
  const watchingStop = phase === 'riding' || phase === 'pending-stop';
  const every = watchingStop ? 5000 : samplePolicy('trail').intervalMs;
  if (!wantProbe) {
    if (webProbeTimer) clearInterval(webProbeTimer);
    webProbeTimer = null;
    webProbeEvery = 0;
    return;
  }
  if (webProbeTimer && webProbeEvery === every) return;
  if (webProbeTimer) clearInterval(webProbeTimer);
  webProbeEvery = every;
  probeOnce();
  webProbeTimer = setInterval(probeOnce, every);
}

function probeOnce() {
  if (!navigator.geolocation || nativeMonitor) return;
  if (document.visibilityState !== 'visible') return;
  const policy = samplePolicy('trail');
  navigator.geolocation.getCurrentPosition(
    (pos) => onWebFix(pos),
    () => applyFixAccuracy(null),
    {
      enableHighAccuracy: policy.priority === 'high',
      maximumAge: tracker.getPhase() === 'idle' ? policy.intervalMs : 0,
      timeout: 20000,
    },
  );
}

function onRewind(minutes) {
  const found = lookupMinutesAgo(loadTrail(), minutes, Date.now());
  const box = $('rewind-result');
  if (!found) {
    rewindTarget = null;
    if (box) box.classList.add('hidden');
    showToast('這段時間沒有記錄。行程中開著這個畫面才會每分鐘記一次。', 'info', 3600);
    return;
  }
  rewindTarget = found;
  if (box) box.classList.remove('hidden');
  const when = formatClock(found.t);
  $('rewind-label').textContent = `${minutes} 分前（${when}） ${found.lat.toFixed(5)}, ${found.lng.toFixed(5)}`;
  showOnMap('rewind-map', found.lat, found.lng);
}

function onRewindCustom() {
  const input = $('rewind-minutes');
  const minutes = parseRewindMinutes(input ? input.value : '');
  if (minutes == null) {
    rewindTarget = null;
    const box = $('rewind-result');
    if (box) box.classList.add('hidden');
    showToast('請輸入 1 到 120 的整數', 'info', 3600);
    return;
  }
  onRewind(minutes);
}

function saveInlineSlot() {
  const active = window.STATE && window.STATE.currentRecord;
  if (!active) {
    showToast('請先按記住停車', 'info');
    return;
  }
  const floor = normalizeFloor($('inline-floor').value);
  const spot = normalizeSpot($('inline-spot').value);
  if (!floor && !spot) {
    showToast('請輸入車位編號', 'info');
    return;
  }
  try {
    patchRecord(active.id, { floor, spot_number: spot });
    active.floor = floor;
    active.spot_number = spot;
    renderPinCard();
    if (typeof renderCurrentCard === 'function' && document.getElementById('current-car-card')) {
      renderCurrentCard(active);
    }
    showToast(spot ? `✅ 已記下車位 ${spot}` : `✅ 已記下 ${floor}`, 'success');
  } catch (err) {
    showToast('❌ 儲存失敗，請重試', 'error');
  }
}

function renderMeetup() {
  const meetup = loadMeetup();
  const timeInput = $('meetup-time');
  if (timeInput && document.activeElement !== timeInput && shownMeetupTime !== (meetup.time || '')) {
    timeInput.value = meetup.time || '';
    shownMeetupTime = meetup.time || '';
  }
  const label = $('meetup-point-label');
  if (meetup.lat != null && meetup.lng != null) {
    label.textContent = meetup.label || `${meetup.lat.toFixed(5)}, ${meetup.lng.toFixed(5)}`;
  } else {
    label.textContent = '尚未設定集合點';
  }
  const count = $('meetup-countdown');
  if (!meetup.time) {
    count.textContent = '設定回來的時間後，這裡會倒數。';
  } else {
    const plan = planMeetupReminder(meetup.time, Date.now());
    count.textContent = plan ? formatCountdown(plan.meetupAt, Date.now()) : '今天的集合時間已過';
  }
  $('btn-meetup-nav').classList.toggle('hidden', meetup.lat == null || meetup.lng == null);
}

function meetupPointFromPark() {
  const active = window.STATE && window.STATE.currentRecord;
  if (!active || typeof hasCoords !== 'function' || !hasCoords(active)) {
    showToast('還沒有停車位置可以當成集合點', 'info');
    return;
  }
  const current = loadMeetup();
  saveMeetup({
    ...current,
    id: current.id || `meet-${Date.now()}`,
    lat: Number(active.latitude),
    lng: Number(active.longitude),
    label: active.address || '停車位置',
  });
  showToast('集合點設在停車位置', 'success');
}

async function meetupPointHere() {
  if (!navigator.geolocation || typeof readParkPosition !== 'function') {
    showToast('此裝置不支援定位', 'warning');
    return;
  }
  const button = $('btn-meetup-here');
  button.disabled = true;
  try {
    const pos = await readParkPosition();
    const current = loadMeetup();
    let label = '目前位置';
    try {
      const name = await reverseName(pos.coords.latitude, pos.coords.longitude);
      if (name) label = name;
    } catch (err) { /* coords still count */ }
    saveMeetup({
      ...current,
      id: current.id || `meet-${Date.now()}`,
      lat: pos.coords.latitude,
      lng: pos.coords.longitude,
      label,
    });
    showToast('集合點設在目前位置', 'success');
  } catch (err) {
    showToast(typeof geoErrorMessage === 'function' ? geoErrorMessage(err) : '定位失敗', 'warning');
  } finally {
    button.disabled = false;
  }
}

function saveMeetupTime() {
  const parsed = normalizeReturnTime($('meetup-time').value);
  if (!parsed.ok) {
    showToast('集合時間看不懂', 'info');
    return;
  }
  const current = loadMeetup();
  let next = { ...current, time: parsed.value };
  if (next.lat == null) {
    const active = window.STATE && window.STATE.currentRecord;
    if (active && typeof hasCoords === 'function' && hasCoords(active)) {
      next = {
        ...next,
        lat: Number(active.latitude),
        lng: Number(active.longitude),
        label: next.label || active.address || '停車位置',
      };
    }
  }
  if (!next.id) next.id = `meet-${Date.now()}`;
  if (current.time !== parsed.value) next.id = `meet-${Date.now()}`;
  saveMeetup(next);
  if (!parsed.value) showToast('已清除集合時間', 'info');
  else showToast('已設定集合時間', 'success');
}

function clearMeetup() {
  if (meetupScheduler) meetupScheduler.clear();
  saveMeetup({ id: '', time: '', lat: null, lng: null, label: '' });
  showToast('已清除集合點', 'info');
}

function openMeetupOffer() {
  $('meetup-offer-modal').classList.remove('hidden');
}

function closeMeetupOffer() {
  $('meetup-offer-modal').classList.add('hidden');
}

function goMeetup() {
  const meetup = loadMeetup();
  closeMeetupOffer();
  openGoogleNav(meetup.lat, meetup.lng);
}

async function reverseName(lat, lng) {
  const url = new URL('https://nominatim.openstreetmap.org/reverse');
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('lat', String(lat));
  url.searchParams.set('lon', String(lng));
  url.searchParams.set('accept-language', 'zh-TW');
  const res = await fetch(url.toString(), { headers: { Accept: 'application/json' } });
  if (!res.ok) return '';
  const data = await res.json();
  return data.display_name || '';
}

async function onPinSaved(saved, pos) {
  renderPinCard();
  if (saved && saved.pin_source !== 'stop' && saved.pin_source !== 'rewind') offerEarlierPlace = true;
  armArrivalWatch(saved);
  renderRecentStop();
  const accuracy = pos && pos.coords ? pos.coords.accuracy : null;
  applyFixAccuracy(accuracy);
  if (isWeakFix(accuracy)) {
    const spot = $('inline-spot');
    if (spot) spot.focus();
  }
  if (!pos || !pos.coords || typeof patchRecord !== 'function') return;
  try {
    const name = await reverseName(pos.coords.latitude, pos.coords.longitude);
    if (!name) return;
    patchRecord(saved.id, { address: name });
    if (window.STATE && window.STATE.currentRecord && window.STATE.currentRecord.id === saved.id) {
      window.STATE.currentRecord.address = name;
    }
    renderPinCard();
  } catch (err) { /* the card keeps coordinates */ }
}

function syncMeetupTimeFromModal(value) {
  const current = loadMeetup();
  const next = { ...current, time: value || '' };
  if (value && !next.id) next.id = `meet-${Date.now()}`;
  if (current.time !== (value || '')) next.id = value ? `meet-${Date.now()}` : current.id;
  if (next.lat == null && window.STATE && window.STATE.currentRecord && hasCoords(window.STATE.currentRecord)) {
    next.lat = Number(window.STATE.currentRecord.latitude);
    next.lng = Number(window.STATE.currentRecord.longitude);
    next.label = next.label || '停車位置';
  }
  saveMeetup(next);
}

async function searchPlaces(query) {
  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('q', query);
  url.searchParams.set('limit', '5');
  url.searchParams.set('accept-language', 'zh-TW');
  const res = await fetch(url.toString(), { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error('search failed');
  const data = await res.json();
  return (Array.isArray(data) ? data : []).map((item) => ({
    name: item.display_name,
    lat: Number(item.lat),
    lng: Number(item.lon),
  })).filter((item) => Number.isFinite(item.lat) && Number.isFinite(item.lng));
}

function showSearchSelection(place) {
  searchSelection = place;
  const box = $('search-result');
  box.classList.remove('hidden');
  $('search-result-name').textContent = place.name;
  showOnMap('search-map', place.lat, place.lng);
}

function renderSearchResults(places) {
  const list = $('search-results');
  if (!places.length) {
    list.innerHTML = '<li class="search-empty">找不到這個地方</li>';
    $('search-result').classList.add('hidden');
    return;
  }
  list.innerHTML = places.map((place, index) => (
    `<li><button type="button" class="search-hit" data-index="${index}">${escapeHtml(place.name)}</button></li>`
  )).join('');
  list.querySelectorAll('.search-hit').forEach((button) => {
    button.addEventListener('click', () => {
      showSearchSelection(places[Number(button.getAttribute('data-index'))]);
    });
  });
  showSearchSelection(places[0]);
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderPinList() {
  const list = $('saved-pin-list');
  const pins = loadPins();
  if (!pins.length) {
    list.innerHTML = '<li class="search-empty">還沒有釘選</li>';
    return;
  }
  list.innerHTML = pins.map((pin) => `
    <li class="saved-pin">
      <p class="saved-pin-name">${escapeHtml(pin.name)}</p>
      <div class="saved-pin-actions">
        <button type="button" data-act="meet" data-id="${pin.id}">設為集合點</button>
        <button type="button" data-act="nav" data-id="${pin.id}">導航</button>
        <button type="button" data-act="del" data-id="${pin.id}">刪除</button>
      </div>
    </li>
  `).join('');
}

function onPinListClick(event) {
  const button = event.target.closest('button');
  if (!button) return;
  const pin = loadPins().find((item) => item.id === button.getAttribute('data-id'));
  if (!pin) return;
  const act = button.getAttribute('data-act');
  if (act === 'nav') openGoogleNav(pin.lat, pin.lng);
  if (act === 'del') savePins(loadPins().filter((item) => item.id !== pin.id));
  if (act === 'meet') {
    const current = loadMeetup();
    saveMeetup({
      ...current,
      id: current.id || `meet-${Date.now()}`,
      lat: pin.lat,
      lng: pin.lng,
      label: pin.name,
    });
    showTab('locate');
    showToast('已設為集合點', 'success');
  }
}

function saveSearchPin() {
  if (!searchSelection) return;
  const pins = loadPins();
  pins.unshift({
    id: `pin-${Date.now()}`,
    name: searchSelection.name,
    lat: searchSelection.lat,
    lng: searchSelection.lng,
    savedAt: Date.now(),
  });
  savePins(pins.slice(0, 30));
  showToast('已存成釘選', 'success');
}

async function onSearchSubmit(event) {
  event.preventDefault();
  const query = $('search-query').value.trim();
  if (!query) return;
  const button = $('search-submit');
  button.disabled = true;
  try {
    const places = await searchPlaces(query);
    renderSearchResults(places);
  } catch (err) {
    showToast('搜尋失敗，請稍後再試', 'warning');
  } finally {
    button.disabled = false;
  }
}

function adoptMeetupFromRecord() {
  const current = loadMeetup();
  if (current.time) return;
  const active = typeof readRecords === 'function' ? readRecords().find(isActiveRecord) : null;
  if (!active || !active.meetup_time) return;
  saveMeetup({
    id: `meet-${active.id}`,
    time: active.meetup_time,
    lat: typeof hasCoords === 'function' && hasCoords(active) ? Number(active.latitude) : null,
    lng: typeof hasCoords === 'function' && hasCoords(active) ? Number(active.longitude) : null,
    label: active.address || '停車位置',
  });
}

function isNativeApp() {
  const cap = window.Capacitor;
  return !!(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform());
}

function attachNative() {
  const cap = window.Capacitor;
  if (!cap || typeof cap.isNativePlatform !== 'function' || !cap.isNativePlatform()) return null;
  if (typeof cap.registerPlugin !== 'function') return null;
  if (!nativeMonitor) nativeMonitor = cap.registerPlugin('ParkingMonitor');
  return nativeMonitor;
}

let lastPermitKey = null;
let permitChain = Promise.resolve();

function revealPermitCard() {
  if (!isNativeApp()) return;
  const card = $('permit-card');
  if (card) card.classList.remove('hidden');
}

function permitKey(summary) {
  return (summary.missing || []).map((item) => item.id).join(',');
}

function settle(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('permit-timeout')), ms);
    Promise.resolve(promise).then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

function renderPermitSummary(summary) {
  const card = $('permit-card');
  const list = $('permit-list');
  const title = $('permit-title');
  const hint = $('permit-hint');
  const button = $('btn-permit');
  if (!card || !list || !summary) return;
  card.classList.remove('hidden');
  card.classList.toggle('is-ready', summary.allGranted);
  if (title) title.textContent = summary.headline;
  const rows = summary.allGranted ? summary.items : summary.items.filter((item) => !item.granted);
  list.innerHTML = rows.map((item) => (
    `<li class="${item.granted ? 'is-on' : 'is-off'}">${item.granted ? '✅' : '❌'} ${item.label}</li>`
  )).join('');
  if (hint) hint.textContent = summary.allGranted ? '' : (summary.hint || '');
  if (button) button.classList.toggle('hidden', summary.allGranted);
}

async function readPermitStatus() {
  const monitor = attachNative();
  if (!monitor || typeof monitor.getPermissionStatus !== 'function') return;
  revealPermitCard();
  try {
    const status = await monitor.getPermissionStatus();
    const summary = summarizePermits(status);
    renderPermitSummary(summary);
    const key = permitKey(summary);
    if (lastPermitKey !== null && key !== lastPermitKey) {
      showToast(summary.allGranted ? '已全部允許' : summary.hint, summary.allGranted ? 'success' : 'info', 4500);
    }
    lastPermitKey = key;
    if (status.location && typeof monitor.start === 'function') monitor.start().catch(() => {});
  } catch (err) {
    console.warn('permit status', err);
  }
}

function refreshPermitFromNative() {
  const run = permitChain.then(() => readPermitStatus());
  permitChain = run.catch(() => {});
  return run;
}

async function askPermits() {
  const monitor = attachNative();
  if (!monitor) {
    showToast('網頁版要開著這個畫面才會提醒', 'info');
    return;
  }
  const button = $('btn-permit');
  if (button) button.disabled = true;
  try {
    const status = await settle(monitor.getPermissionStatus(), 4000);
    const summary = summarizePermits(status);
    renderPermitSummary(summary);
    lastPermitKey = permitKey(summary);
    if (!summary.action) {
      showToast('已全部允許', 'success');
      return;
    }
    if (summary.action.kind === 'battery') {
      await settle(monitor.requestBatteryExemption(), 4000);
      showToast(summary.hint, 'info', 4500);
      return;
    }
    if (summary.action.kind === 'popup') {
      const open = typeof monitor.openPopupSettings === 'function'
        ? monitor.openPopupSettings()
        : monitor.openAppSettings();
      await settle(open, 4000);
      showToast(summary.hint || '請把彈出通知打開', 'info', 4500);
      return;
    }
    if (summary.action.kind === 'fullscreen') {
      const open = typeof monitor.openFullScreenSettings === 'function'
        ? monitor.openFullScreenSettings()
        : monitor.openAppSettings();
      await settle(open, 4000);
      showToast(summary.hint, 'info', 4500);
      return;
    }
    if (summary.action.kind === 'settings') {
      await settle(monitor.openAppSettings(), 4000);
      showToast(summary.hint || '請到設定打開缺少的項目', 'info', 4500);
      return;
    }
    const before = !!status[summary.action.id];
    let after = status;
    try {
      after = await settle(monitor.requestOne({ id: summary.action.id }), 15000);
    } catch (err) {
      console.warn(err);
    }
    if (!after || typeof after.location !== 'boolean') {
      try {
        after = await settle(monitor.getPermissionStatus(), 4000);
      } catch (err) {
        after = status;
      }
    }
    const next = summarizePermits(after);
    renderPermitSummary(next);
    lastPermitKey = permitKey(next);
    if (next.allGranted) {
      showToast('已全部允許', 'success');
      return;
    }
    if (!after[summary.action.id] && before === !!after[summary.action.id]) {
      await settle(monitor.openAppSettings(), 4000);
      showToast(next.hint || '請到設定打開缺少的項目', 'info', 4500);
    }
  } catch (err) {
    console.warn(err);
    try {
      await monitor.openAppSettings();
    } catch (openErr) {
      console.warn(openErr);
    }
    showToast('請到設定打開缺少的項目', 'warning', 4000);
  } finally {
    if (button) button.disabled = false;
  }
}

function openClearPin(reason) {
  const title = $('clear-pin-title');
  if (title) {
    if (reason === 'arrived') title.textContent = '已到停車位置，要清掉這筆嗎？';
    else if (reason === 'main') title.textContent = clearRecordPlan(true).confirm;
    else title.textContent = '這筆停車紀錄要清掉嗎？';
  }
  const modal = $('clear-pin-modal');
  if (modal) modal.classList.remove('hidden');
}

function closeClearPin() {
  const title = $('clear-pin-title');
  const arrived = title && (title.textContent || '').indexOf('已到停車位置') === 0;
  const modal = $('clear-pin-modal');
  if (modal) modal.classList.add('hidden');
  if (!arrived) return;
  const watch = loadWatch();
  if (watch) saveWatch(snoozeArrivalWatch(watch));
}

function clearActivePin() {
  closeClearPin();
  const active = window.STATE && window.STATE.currentRecord;
  if (!active || typeof patchRecord !== 'function') return;
  try {
    patchRecord(active.id, { is_active: false });
  } catch (err) {
    showToast('清掉失敗，請再試一次', 'error');
    return;
  }
  localStorage.removeItem(WATCH_KEY);
  if (arrivalTimer) {
    clearInterval(arrivalTimer);
    arrivalTimer = null;
  }
  if (nativeMonitor && typeof nativeMonitor.cancelReminder === 'function') {
    nativeMonitor.cancelReminder().catch(() => {});
  }
  if (window.STATE) window.STATE.currentRecord = null;
  renderPinCard();
  if (typeof showPlaceholder === 'function') showPlaceholder();
  showToast('已清掉這筆停車紀錄', 'success');
}

function loadWatch() {
  const data = loadJson(WATCH_KEY, null);
  if (!data || typeof data !== 'object' || !data.id) return null;
  return data;
}

function saveWatch(watch) {
  if (!watch) {
    localStorage.removeItem(WATCH_KEY);
    return;
  }
  localStorage.setItem(WATCH_KEY, JSON.stringify(watch));
}

function armArrivalWatch(record) {
  if (!record || !record.id) return;
  const existing = loadWatch();
  if (!existing || existing.id !== record.id) {
    saveWatch({
      id: record.id,
      since: Number(record.parked_at) || Date.now(),
      left: false,
      outsideSince: 0,
      snoozed: false,
      prompted: false,
    });
  }
  if (!arrivalTimer) arrivalTimer = setInterval(checkArrival, 15000);
  checkArrival();
}

function noteArrivalFix(lat, lng) {
  const watch = loadWatch();
  const active = window.STATE && window.STATE.currentRecord;
  if (!watch || !active || watch.id !== active.id || !hasCoords(active) || typeof haversineMeters !== 'function') return;
  const meters = haversineMeters(lat, lng, Number(active.latitude), Number(active.longitude));
  const stepped = stepArrivalWatch(watch, { meters, now: Date.now() });
  saveWatch(stepped.watch);
  if (stepped.offer) openClearPin('arrived');
}

function checkArrival() {
  if (!navigator.geolocation) return;
  const watch = loadWatch();
  const active = window.STATE && window.STATE.currentRecord;
  if (!watch || !active || watch.id !== active.id || !hasCoords(active)) return;
  navigator.geolocation.getCurrentPosition((pos) => {
    noteArrivalFix(pos.coords.latitude, pos.coords.longitude);
  }, () => {}, { enableHighAccuracy: true, timeout: 8000, maximumAge: 5000 });
}

function freshStop() {
  const data = loadJson(RECENT_STOP_KEY, null);
  if (!data || !isFreshStop(data.detectedAt, Date.now())) return null;
  const lat = Number(data.lat);
  const lng = Number(data.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat, lng, detectedAt: Number(data.detectedAt) };
}

function noteRecentStop(stop) {
  if (!stop || !isFreshStop(stop.detectedAt, Date.now())) return;
  const lat = Number(stop.lat);
  const lng = Number(stop.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
  localStorage.setItem(RECENT_STOP_KEY, JSON.stringify({
    lat,
    lng,
    detectedAt: Number(stop.detectedAt),
  }));
  renderRecentStop();
}

function renderRecentStop() {
  const card = $('recent-stop');
  if (!card) return;
  const stop = freshStop();
  const active = window.STATE && window.STATE.currentRecord;
  const sameSpot = stop && active && hasCoords(active) && typeof haversineMeters === 'function'
    && haversineMeters(stop.lat, stop.lng, Number(active.latitude), Number(active.longitude)) <= 40;
  const showStop = !!stop && !sameSpot;
  const show = showStop || offerEarlierPlace;
  card.classList.toggle('hidden', !show);
  const label = $('recent-stop-label');
  const button = $('btn-use-stop');
  if (label) {
    label.textContent = showStop
      ? `${formatClock(stop.detectedAt)} 停下。要改記成這個地方嗎？`
      : '要改記成更早的位置嗎？';
  }
  if (button) button.classList.toggle('hidden', !showStop);
}

function placeFrom(lat, lng) {
  return { coords: { latitude: lat, longitude: lng, accuracy: 25, speed: 0 } };
}

async function usePlace(lat, lng, source) {
  const active = window.STATE && window.STATE.currentRecord;
  if (active && typeof patchRecord === 'function') {
    try {
      patchRecord(active.id, { latitude: lat, longitude: lng, address: '', pin_source: source });
    } catch (err) {
      showToast('改記失敗，請再試一次', 'error');
      return;
    }
    active.latitude = lat;
    active.longitude = lng;
    active.pin_source = source;
    offerEarlierPlace = false;
    renderPinCard();
    renderRecentStop();
    showToast(source === 'stop' ? '已改成剛才停下的位置' : '已改成時間回推位置', 'success');
    return;
  }
  offerEarlierPlace = false;
  await parkHere({ isPinOptions: true, source, position: placeFrom(lat, lng) });
}

function useRewindPlace(minutes) {
  const found = lookupMinutesAgo(loadTrail(), minutes, Date.now());
  if (!found) {
    showToast('這段時間沒有記錄。行程中開著這個畫面才會每分鐘記一次。', 'info', 3600);
    return;
  }
  onRewind(minutes);
  usePlace(found.lat, found.lng, 'rewind');
}

async function refreshRecentStop() {
  const monitor = attachNative();
  if (monitor && typeof monitor.getRecentStop === 'function') {
    try {
      const stop = await monitor.getRecentStop();
      if (stop && stop.detectedAt) noteRecentStop(stop);
    } catch (err) {
      console.warn('recent stop', err);
    }
  }
  renderRecentStop();
}

async function openLaunchParking() {
  const monitor = attachNative();
  if (!monitor || typeof monitor.getLaunchParking !== 'function') return;
  try {
    const launch = await monitor.getLaunchParking();
    if (launch && launch.id) handleDecision(launch, null);
  } catch (err) {
    console.warn('launch parking', err);
  }
}

async function setupNative() {
  const cap = window.Capacitor;
  if (!cap || typeof cap.isNativePlatform !== 'function' || !cap.isNativePlatform()) return;
  if (typeof cap.registerPlugin !== 'function') return;
  try {
    nativeMonitor = cap.registerPlugin('ParkingMonitor');
    nativeMonitor.addListener('resume', () => {
      refreshPermitFromNative();
      openLaunchParking();
      refreshRecentStop();
    });
    await refreshPermitFromNative();
    nativeMonitor.addListener('sample', (sample) => {
      const pos = positionFrom(sample);
      if (!pos) return;
      rememberSample(pos, Number(sample.t) || Date.now());
      noteArrivalFix(Number(sample.lat), Number(sample.lng));
      if (sample.accuracy != null) applyFixAccuracy(sample.accuracy);
    });
    nativeMonitor.addListener('decision', (decision) => {
      handleDecision(decision, null);
    });
    const drained = await nativeMonitor.drainSamples();
    if (drained && Array.isArray(drained.samples) && drained.samples.length) {
      saveTrail(ingestSamples(loadTrail(), drained.samples, Date.now()));
    }
    const pending = await nativeMonitor.consumeDecision();
    if (pending && pending.type) handleDecision(pending, null);
    await openLaunchParking();
    await refreshRecentStop();
  } catch (err) {
    console.warn('native monitor unavailable', err);
  }
}

function bindMeetupScheduler() {
  meetupScheduler = createMeetupScheduler({
    now: () => Date.now(),
    setTimeout: (fn, ms) => window.setTimeout(fn, ms),
    clearTimeout: (id) => window.clearTimeout(id),
    getInput: () => {
      const meetup = loadMeetup();
      if (!meetup.time) return null;
      return { id: meetup.id || 'meetup', time: meetup.time };
    },
    onFire: () => openMeetupOffer(),
  });
  meetupScheduler.sync();
  countdownTimer = setInterval(() => {
    renderMeetup();
    if (meetupScheduler) meetupScheduler.sync();
  }, 30000);
}

export function startParkingNext() {
  revealPermitCard();
  renderPinCard();
  const activePin = window.STATE && window.STATE.currentRecord;
  if (activePin) armArrivalWatch(activePin);
  renderRecentStop();
  renderMeetup();
  renderPinList();
  adoptMeetupFromRecord();

  $('tab-locate').addEventListener('click', () => showTab('locate'));
  $('tab-search').addEventListener('click', () => showTab('search'));
  $('btn-nav-back').addEventListener('click', () => {
    const active = window.STATE && window.STATE.currentRecord;
    if (!active || !hasCoords(active)) return;
    armArrivalWatch(active);
    openGoogleNav(Number(active.latitude), Number(active.longitude));
  });
  $('btn-clear-pin').addEventListener('click', () => openClearPin('manual'));
  const clearMain = $('btn-clear-main');
  if (clearMain) clearMain.addEventListener('click', () => {
    if (clearMain.disabled) return;
    openClearPin('main');
  });
  $('clear-pin-no').addEventListener('click', closeClearPin);
  $('clear-pin-yes').addEventListener('click', clearActivePin);
  const permit = $('btn-permit');
  if (permit) permit.addEventListener('click', () => { askPermits(); });
  $('btn-save-slot').addEventListener('click', saveInlineSlot);
  document.querySelectorAll('.rewind-btn').forEach((button) => {
    if (button.hasAttribute('data-use-min')) return;
    button.addEventListener('click', () => onRewind(Number(button.getAttribute('data-min'))));
  });
  document.querySelectorAll('[data-use-min]').forEach((button) => {
    button.addEventListener('click', () => useRewindPlace(Number(button.getAttribute('data-use-min'))));
  });
  const useStop = $('btn-use-stop');
  if (useStop) useStop.addEventListener('click', () => {
    const stop = freshStop();
    if (!stop) return;
    usePlace(stop.lat, stop.lng, 'stop');
  });
  const rewindCustom = $('btn-rewind-custom');
  if (rewindCustom) rewindCustom.addEventListener('click', onRewindCustom);
  const rewindMinutes = $('rewind-minutes');
  if (rewindMinutes) {
    rewindMinutes.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        onRewindCustom();
      }
    });
  }
  $('btn-rewind-nav').addEventListener('click', () => {
    if (!rewindTarget) return;
    openGoogleNav(rewindTarget.lat, rewindTarget.lng);
  });
  $('btn-meetup-park').addEventListener('click', meetupPointFromPark);
  $('btn-meetup-here').addEventListener('click', () => { meetupPointHere(); });
  $('btn-meetup-save').addEventListener('click', saveMeetupTime);
  $('btn-meetup-clear').addEventListener('click', clearMeetup);
  $('btn-meetup-nav').addEventListener('click', goMeetup);
  $('meetup-offer-later').addEventListener('click', closeMeetupOffer);
  $('meetup-offer-go').addEventListener('click', goMeetup);
  $('car-prompt-no').addEventListener('click', closeCarPrompt);
  $('car-prompt-yes').addEventListener('click', () => { acceptCarPrompt(); });
  $('search-form').addEventListener('submit', onSearchSubmit);
  $('btn-search-nav').addEventListener('click', () => {
    if (!searchSelection) return;
    openGoogleNav(searchSelection.lat, searchSelection.lng);
  });
  $('btn-search-save').addEventListener('click', saveSearchPin);
  $('saved-pin-list').addEventListener('click', onPinListClick);
  document.addEventListener('visibilitychange', () => {
    syncWebProbe();
    if (document.visibilityState === 'visible') {
      refreshPermitFromNative();
      openLaunchParking();
    }
    if (document.visibilityState === 'visible' && nativeMonitor) {
      nativeMonitor.drainSamples().then((drained) => {
        if (drained && Array.isArray(drained.samples) && drained.samples.length) {
          saveTrail(ingestSamples(loadTrail(), drained.samples, Date.now()));
        }
      }).catch(() => {});
      nativeMonitor.consumeDecision().then((pending) => {
        if (pending && pending.type) handleDecision(pending, null);
      }).catch(() => {});
    }
    if (meetupScheduler) meetupScheduler.sync();
  });

  bindMeetupScheduler();
  setupNative().finally(syncWebProbe);

  window.renderPinCard = renderPinCard;
  window.onPinSaved = onPinSaved;
  window.__handleParkingDecision = handleDecision;
  window.__renderPermitSummary = renderPermitSummary;
  window.applyFixAccuracy = applyFixAccuracy;
  window.syncMeetupTimeFromModal = syncMeetupTimeFromModal;
}

export const __test = {
  PRESETS_MIN,
};
