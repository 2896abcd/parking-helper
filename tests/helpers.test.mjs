import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appSource = fs.readFileSync(path.join(root, 'app.js'), 'utf8');

function extractFunction(name) {
  const start = appSource.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`missing function ${name}`);
  const next = appSource.indexOf('\nfunction ', start + 1);
  if (next < 0) throw new Error(`cannot bound function ${name}`);
  return appSource.slice(start, next);
}

function loadHelpers() {
  const code = [
    extractFunction('normalizeFloor'),
    extractFunction('normalizeSpot'),
    extractFunction('buildWalkingNavUrl'),
    'this.normalizeFloor = normalizeFloor;',
    'this.normalizeSpot = normalizeSpot;',
    'this.buildWalkingNavUrl = buildWalkingNavUrl;',
  ].join('\n');
  const ctx = {};
  vm.runInNewContext(code, ctx);
  return ctx;
}

const helpers = loadHelpers();

describe('existing helpers still work', () => {
  test('normalizeFloor formats 3, B2 and -2', () => {
    assert.equal(helpers.normalizeFloor('3'), '3F');
    assert.equal(helpers.normalizeFloor('B2'), 'B2');
    assert.equal(helpers.normalizeFloor('-2'), 'B2');
    assert.equal(helpers.normalizeFloor('  '), '');
  });

  test('normalizeSpot trims and keeps the text', () => {
    assert.equal(helpers.normalizeSpot('  A12  '), 'A12');
    assert.equal(helpers.normalizeSpot('1083'), '1083');
    assert.equal(helpers.normalizeSpot(''), '');
  });

  test('walking navigation URL stays on foot', () => {
    const url = helpers.buildWalkingNavUrl(25.03, 121.56, '定位點', 'web');
    assert.equal(url, 'https://www.google.com/maps/dir/?api=1&destination=25.03,121.56&travelmode=walking');
    assert.match(helpers.buildWalkingNavUrl(25.03, 121.56, '定位點', 'android'), /mode=w/);
    assert.match(helpers.buildWalkingNavUrl(25.03, 121.56, '定位點', 'ios'), /dirflg=w/);
  });
});
