import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gaugeFraction } from '../src/ui.js';

test('gauge gives each AQI category an equal sixth of the arc', () => {
  assert.equal(gaugeFraction(0), 0);
  assert.equal(gaugeFraction(50), 1 / 6);
  assert.equal(gaugeFraction(100), 2 / 6);
  assert.equal(gaugeFraction(250), 4.5 / 6);
  assert.equal(gaugeFraction(500), 1);
});

test('gauge clamps out-of-range values', () => {
  assert.equal(gaugeFraction(-20), 0);
  assert.equal(gaugeFraction(900), 1);
});

test('haze particle density rises with AQI and scales down on small screens', async () => {
  const { particleCount } = await import('../src/haze.js');
  assert.ok(particleCount(300) > particleCount(30));
  assert.ok(particleCount(150, 375 * 812) < particleCount(150));
  assert.equal(particleCount(null), 50);
  assert.equal(particleCount(9999), particleCount(500));
});
