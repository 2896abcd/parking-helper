import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { WEAK_ACCURACY_M, isWeakFix } from '../js/indoor.js';

describe('indoor or weak GPS', () => {
  test('a tight fix stays outdoor', () => {
    assert.equal(WEAK_ACCURACY_M, 40);
    assert.equal(isWeakFix(8), false);
    assert.equal(isWeakFix(40), false);
  });

  test('poor accuracy, a missing fix, or a bad number shows the stall field', () => {
    assert.equal(isWeakFix(41), true);
    assert.equal(isWeakFix(120), true);
    assert.equal(isWeakFix(null), true);
    assert.equal(isWeakFix(undefined), true);
    assert.equal(isWeakFix(Number.NaN), true);
  });
});
