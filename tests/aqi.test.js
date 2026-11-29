import { test } from 'node:test';
import assert from 'node:assert/strict';
import { concentrationToAqi, categorize, dominantPollutant } from '../src/aqi.js';

test('PM2.5 breakpoints map to the EPA 2024 index', () => {
  assert.equal(concentrationToAqi('pm2_5', 0), 0);
  assert.equal(concentrationToAqi('pm2_5', 9.0), 50);
  assert.equal(concentrationToAqi('pm2_5', 9.1), 51);
  assert.equal(concentrationToAqi('pm2_5', 35.4), 100);
  assert.equal(concentrationToAqi('pm2_5', 55.5), 151);
  assert.equal(concentrationToAqi('pm2_5', 325.4), 500);
});

test('PM2.5 concentrations are truncated to one decimal before lookup', () => {
  assert.equal(concentrationToAqi('pm2_5', 9.05), 50);
});

test('PM10 breakpoints map correctly and truncate to integers', () => {
  assert.equal(concentrationToAqi('pm10', 54.9), 50);
  assert.equal(concentrationToAqi('pm10', 154), 100);
  assert.equal(concentrationToAqi('pm10', 255), 151);
});

test('values beyond the scale are capped at 500', () => {
  assert.equal(concentrationToAqi('pm2_5', 900), 500);
});

test('invalid inputs return null', () => {
  assert.equal(concentrationToAqi('pm2_5', -1), null);
  assert.equal(concentrationToAqi('pm2_5', Number.NaN), null);
  assert.equal(concentrationToAqi('pm2_5', undefined), null);
  assert.equal(concentrationToAqi('unknown', 10), null);
});

test('categorize returns the right EPA category at each boundary', () => {
  assert.equal(categorize(0).key, 'good');
  assert.equal(categorize(50).key, 'good');
  assert.equal(categorize(51).key, 'moderate');
  assert.equal(categorize(101).key, 'usg');
  assert.equal(categorize(151).key, 'unhealthy');
  assert.equal(categorize(201).key, 'very-unhealthy');
  assert.equal(categorize(301).key, 'hazardous');
  assert.equal(categorize(Number.NaN).key, 'good');
});

test('dominantPollutant picks the highest valid sub-index', () => {
  assert.equal(dominantPollutant({ pm2_5: 120, ozone: 80, pm10: null }), 'pm2_5');
  assert.equal(dominantPollutant({ ozone: 160, pm2_5: 40 }), 'ozone');
  assert.equal(dominantPollutant({}), null);
  assert.equal(dominantPollutant(undefined), null);
});
