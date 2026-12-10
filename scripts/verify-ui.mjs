/**
 * Open the app at 390x844, exercise both tabs, and write screenshots.
 * Usage: node scripts/verify-ui.mjs [screenshotDir]
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.resolve(process.argv[2] || path.join(root, 'tmp-shots'));
fs.mkdirSync(outDir, { recursive: true });

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.mjs': 'text/javascript; charset=utf-8',
};

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const rel = urlPath === '/' ? 'index (1).html' : urlPath.replace(/^\//, '');
      const file = path.normalize(path.join(root, rel));
      if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
      res.end(fs.readFileSync(file));
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

const server = await startServer();
const port = server.address().port;
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

const errors = [];
try {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    permissions: ['geolocation'],
    geolocation: { latitude: 25.0478, longitude: 121.517, accuracy: 85 },
    locale: 'zh-TW',
  });
  const page = await context.newPage();
  page.on('pageerror', (err) => errors.push(String(err)));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });

  await page.route('**/nominatim.openstreetmap.org/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/reverse')) {
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ display_name: '台北市中正區北平西路3號' }),
      });
      return;
    }
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify([
        { display_name: '台北車站', lat: '25.0478', lon: '121.5170' },
        { display_name: '台北車站 東出口', lat: '25.0472', lon: '121.5178' },
      ]),
    });
  });

  await page.route('**/*tile.openstreetmap.org/**', (route) => route.continue());

  const now = Date.now();
  await page.addInitScript((stamp) => {
    const points = [];
    for (let i = 0; i <= 40; i += 1) {
      points.push({
        t: stamp - i * 60000,
        lat: 25.0478 + i * 0.00008,
        lng: 121.517,
        accuracy: 25,
      });
    }
    localStorage.setItem('parking_trail', JSON.stringify(points));
    localStorage.setItem('parking_vehicle_type', 'motorcycle');
  }, now);

  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#btn-park');
  await page.waitForFunction(() => typeof window.onPinSaved === 'function');

  await page.waitForFunction(() => typeof window.__renderPermitSummary === 'function');
  await page.evaluate(() => {
    window.__renderPermitSummary({
      allGranted: false,
      headline: '鎖屏也能提醒',
      hint: '請允許位置、一律允許位置、身體活動、通知、彈出通知和全螢幕通知，並不要讓電池限制這個 App。否則鎖屏後問不到。還缺：一律允許位置、彈出通知、全螢幕通知、電池不限制。請到設定打開。',
      items: [
        { label: '位置', granted: true },
        { label: '一律允許位置', granted: false },
        { label: '身體活動', granted: true },
        { label: '通知', granted: true },
        { label: '彈出通知', granted: false },
        { label: '全螢幕通知', granted: false },
        { label: '電池不限制', granted: false },
      ],
    });
  });
  await page.locator('#btn-park').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(outDir, 'permit_missing.png') });
  await page.evaluate(() => {
    window.__renderPermitSummary({
      allGranted: true,
      headline: '✅ 已全部允許',
      hint: '',
      items: [
        { label: '位置', granted: true },
        { label: '一律允許位置', granted: true },
        { label: '身體活動', granted: true },
        { label: '通知', granted: true },
        { label: '彈出通知', granted: true },
        { label: '全螢幕通知', granted: true },
        { label: '電池不限制', granted: true },
      ],
    });
  });
  await page.screenshot({ path: path.join(outDir, 'permit_ok.png') });
  await page.evaluate(() => document.getElementById('permit-card').classList.add('hidden'));

  await page.click('#btn-park');
  await page.waitForSelector('#last-pin-card:not(.hidden)');
  await page.waitForFunction(() => {
    const text = document.getElementById('pin-card-title').textContent || '';
    return text.includes('已記下') && !text.includes('已自動記下');
  });
  await page.waitForSelector('#indoor-slot:not(.hidden)');
  await page.fill('#inline-floor', 'B2');
  await page.fill('#inline-spot', '1083');
  await page.click('#btn-save-slot');
  await page.waitForFunction(() => (document.getElementById('pin-card-place').textContent || '').includes('1083'));
  await page.evaluate(() => document.getElementById('toast').classList.add('hidden'));
  await page.locator('#btn-park').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(outDir, 'locate_home.png') });
  await page.click('#btn-clear-pin');
  await page.waitForSelector('#clear-pin-modal:not(.hidden)');
  const clearTitle = await page.locator('#clear-pin-title').innerText();
  if (clearTitle !== '這筆停車紀錄要清掉嗎？') errors.push('clear title: ' + clearTitle);
  await page.screenshot({ path: path.join(outDir, 'clear_pin.png') });
  await page.click('#clear-pin-no');
  await page.waitForSelector('#clear-pin-modal', { state: 'hidden' });

  const goodHidden = await page.evaluate(async () => {
    window.applyFixAccuracy(12);
    await new Promise((resolve) => setTimeout(resolve, 30));
    const hidden = document.getElementById('indoor-slot').classList.contains('hidden');
    window.applyFixAccuracy(85);
    return hidden;
  });
  if (!goodHidden) errors.push('good GPS should hide the stall field');
  await page.waitForSelector('#indoor-slot:not(.hidden)');

  await page.click('.rewind-btn[data-min="10"]');
  await page.waitForSelector('#rewind-result:not(.hidden)');
  const rewindText = await page.locator('#rewind-label').innerText();
  if (!rewindText.includes('10 分前')) errors.push('rewind label missing: ' + rewindText);
  const rewindTitle = await page.locator('#rewind-block h2').innerText();
  if (!rewindTitle.includes('時間回推位置') || rewindTitle.includes('時間回推位置位置')) {
    errors.push('rewind title: ' + rewindTitle);
  }
  await page.fill('#rewind-minutes', '18');
  await page.click('#btn-rewind-custom');
  await page.waitForFunction(() => (document.getElementById('rewind-label').textContent || '').includes('18 分前'));
  await page.fill('#rewind-minutes', '18.5');
  await page.click('#btn-rewind-custom');
  await page.waitForFunction(() => (document.getElementById('toast').textContent || '').includes('請輸入 1 到 120 的整數'));
  const hiddenAfterBad = await page.evaluate(() => document.getElementById('rewind-result').classList.contains('hidden'));
  if (!hiddenAfterBad) errors.push('invalid custom minutes still showed a place');
  await page.fill('#rewind-minutes', '24');
  await page.click('#btn-rewind-custom');
  await page.waitForFunction(() => (document.getElementById('rewind-label').textContent || '').includes('24 分前'));
  await page.waitForSelector('#btn-rewind-nav');

  const returnAt = new Date(now + 20 * 60 * 1000);
  const hh = String(returnAt.getHours()).padStart(2, '0');
  const mm = String(returnAt.getMinutes()).padStart(2, '0');
  await page.fill('#meetup-time', `${hh}${mm}`);
  await page.click('#btn-meetup-park');
  await page.click('#btn-meetup-save');
  await page.waitForFunction(() => (document.getElementById('meetup-countdown').textContent || '').includes('還有'));

  await page.evaluate(() => document.getElementById('toast').classList.add('hidden'));
  await page.locator('#btn-park').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(outDir, 'locate_tab_top.png') });
  await page.evaluate(() => document.getElementById('toast').classList.add('hidden'));
  await page.locator('#rewind-block').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(outDir, 'locate_tab_rewind.png') });
  await page.locator('#meetup-block').scrollIntoViewIfNeeded();
  await page.evaluate(() => document.getElementById('toast').classList.add('hidden'));
  await page.screenshot({ path: path.join(outDir, 'locate_tab_meetup.png') });

  await page.locator('#btn-park').scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    window.readParkPosition = () => Promise.reject(new Error('stop fix only'));
    window.__handleParkingDecision({
      type: 'prompt',
      id: 'stop-test',
      text: '要記住停車位置嗎？',
      accept: '記',
      dismiss: '不用',
      detectedAt: Date.now(),
    }, {
      coords: { latitude: 25.021, longitude: 121.501, accuracy: 8, speed: 0 },
    });
  });
  await page.waitForSelector('#car-prompt-modal:not(.hidden)');
  const prompt = await page.locator('#car-prompt-title').innerText();
  if (prompt !== '要記住停車位置嗎？') errors.push('prompt text: ' + prompt);
  const yes = await page.locator('#car-prompt-yes').innerText();
  const no = await page.locator('#car-prompt-no').innerText();
  if (yes !== '記住' || no !== '不用') errors.push(`buttons ${yes}/${no}`);
  await page.evaluate(() => {
    document.getElementById('toast').classList.add('hidden');
    const modal = document.getElementById('car-prompt-modal');
    modal.style.animation = 'none';
    modal.style.opacity = '1';
  });
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(outDir, 'pin_prompt.png') });
  await context.setGeolocation({ latitude: 25.2, longitude: 121.8, accuracy: 10 });
  await page.click('#car-prompt-yes');
  await page.waitForFunction(() => {
    const raw = localStorage.getItem('parking_records');
    const rows = raw ? JSON.parse(raw) : [];
    const active = rows.find((row) => row.is_active === true);
    return active && Math.abs(active.latitude - 25.021) < 0.0001;
  });

  await page.click('#tab-search');
  await page.waitForSelector('#panel-search:not(.hidden)');
  await page.fill('#search-query', '台北車站');
  await page.click('#search-submit');
  await page.waitForSelector('#search-result:not(.hidden)');
  await page.click('#btn-search-save');
  await page.waitForSelector('.saved-pin');
  await page.evaluate(() => document.getElementById('toast').classList.add('hidden'));
  const savedName = await page.locator('.saved-pin-name').innerText();
  if (!savedName.includes('台北車站')) errors.push('saved pin: ' + savedName);
  const navLabel = await page.locator('#btn-search-nav').innerText();
  const saveLabel = await page.locator('#btn-search-save').innerText();
  if (navLabel !== '導航' || saveLabel !== '存成釘選') errors.push(`search buttons ${navLabel}/${saveLabel}`);
  await page.screenshot({ path: path.join(outDir, 'search_tab.png') });

  await page.click('#tab-locate');
  await page.waitForSelector('#panel-locate:not(.hidden)');
  await page.evaluate(() => document.getElementById('toast').classList.add('hidden'));
  await page.locator('#btn-park').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(outDir, 'locate_tab.png') });
} finally {
  await browser.close();
  server.close();
}

if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log('ui ok');
console.log(fs.readdirSync(outDir).join('\n'));
