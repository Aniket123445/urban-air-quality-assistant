import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  createClient, normalizeAirQuality, sanitizeQuery, isValidCoordinate,
  buildAirUrl, buildGeocodeUrl, ApiError, AIR_URL,
} from '../src/api.js';

const payload = {
  current: {
    time: '2026-11-29T10:00', us_aqi: 160, us_aqi_pm2_5: 160, us_aqi_ozone: 40,
    pm2_5: 70.2, pm10: 90, ozone: 60, nitrogen_dioxide: 30,
  },
  hourly: { time: ['2026-11-29T10:00', '2026-11-29T11:00'], us_aqi: [160, null], pm2_5: [70.2, 20] },
};

function fakeFetch(body, { ok = true, status = 200 } = {}) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts });
    return { ok, status, json: async () => body };
  };
  fn.calls = calls;
  return fn;
}

describe('input validation', () => {
  test('coordinates', () => {
    assert.equal(isValidCoordinate(28.6, 77.2), true);
    assert.equal(isValidCoordinate(91, 0), false);
    assert.equal(isValidCoordinate(0, -181), false);
    assert.equal(isValidCoordinate('28', 77), false);
  });

  test('queries are trimmed, stripped of control characters and bounded', () => {
    assert.equal(sanitizeQuery('  New   Delhi \n'), 'New Delhi');
    assert.equal(sanitizeQuery('a'), null);
    assert.equal(sanitizeQuery(undefined), null);
    assert.equal(sanitizeQuery('x'.repeat(500)).length, 100);
  });

  test('URLs encode user input safely', () => {
    const url = new URL(buildGeocodeUrl('São Paulo&count=999'));
    assert.equal(url.searchParams.get('name'), 'São Paulo&count=999');
    assert.equal(url.searchParams.get('count'), '5');
    assert.ok(buildAirUrl(28.61394, 77.20902).startsWith(AIR_URL));
    assert.match(buildAirUrl(28.61394, 77.20902), /latitude=28\.614&longitude=77\.209/);
  });
});

describe('normalizeAirQuality', () => {
  test('maps provider fields and fills missing hourly AQI from PM2.5', () => {
    const r = normalizeAirQuality(payload);
    assert.equal(r.current.aqi, 160);
    assert.equal(r.current.subIndices.pm2_5, 160);
    assert.equal(r.current.subIndices.pm10, 68); // computed from 90 µg/m³
    assert.deepEqual(r.hourly, [
      { time: '2026-11-29T10:00', aqi: 160 },
      { time: '2026-11-29T11:00', aqi: 71 },
    ]);
  });

  test('computes overall AQI when the provider omits it', () => {
    const r = normalizeAirQuality({ current: { time: '2026-11-29T10:00', pm2_5: 35.4 } });
    assert.equal(r.current.aqi, 100);
  });

  test('throws a friendly error for unusable payloads', () => {
    assert.throws(() => normalizeAirQuality({}), ApiError);
    assert.throws(() => normalizeAirQuality({ current: { time: 'x' } }), ApiError);
  });
});

describe('client', () => {
  test('caches identical requests within the TTL', async () => {
    let t = 0;
    const fetchImpl = fakeFetch(payload);
    const client = createClient({ fetchImpl, now: () => t });
    await client.getAirQuality(28.6, 77.2);
    await client.getAirQuality(28.6, 77.2);
    assert.equal(fetchImpl.calls.length, 1);
    t = 11 * 60 * 1000; // past the 10-minute TTL
    await client.getAirQuality(28.6, 77.2);
    assert.equal(fetchImpl.calls.length, 2);
  });

  test('sends no credentials or referrer', async () => {
    const fetchImpl = fakeFetch(payload);
    await createClient({ fetchImpl }).getAirQuality(1, 1);
    assert.equal(fetchImpl.calls[0].opts.credentials, 'omit');
    assert.equal(fetchImpl.calls[0].opts.referrerPolicy, 'no-referrer');
  });

  test('rejects invalid coordinates without a network call', async () => {
    const fetchImpl = fakeFetch(payload);
    await assert.rejects(createClient({ fetchImpl }).getAirQuality(200, 0), ApiError);
    assert.equal(fetchImpl.calls.length, 0);
  });

  test('wraps HTTP and network failures in ApiError', async () => {
    await assert.rejects(createClient({ fetchImpl: fakeFetch({}, { ok: false, status: 503 }) }).getAirQuality(1, 1), /HTTP 503/);
    const failing = async () => { throw new TypeError('offline'); };
    await assert.rejects(createClient({ fetchImpl: failing }).getAirQuality(1, 1), /Network error/);
  });

  test('searchPlaces filters bad results and builds labels', async () => {
    const fetchImpl = fakeFetch({ results: [
      { name: 'Pune', admin1: 'Maharashtra', country: 'India', latitude: 18.5, longitude: 73.8 },
      { name: 'Broken', latitude: 999, longitude: 0 },
    ] });
    const places = await createClient({ fetchImpl }).searchPlaces('Pune');
    assert.deepEqual(places, [{ name: 'Pune', label: 'Pune, Maharashtra, India', latitude: 18.5, longitude: 73.8 }]);
    await assert.rejects(createClient({ fetchImpl }).searchPlaces(' '), ApiError);
  });
});
