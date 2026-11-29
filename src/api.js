/**
 * Data access for the free, key-less Open-Meteo APIs.
 * - No API keys or secrets are needed, so nothing sensitive lives in the repo.
 * - Every input is validated before it is placed in a URL (encoded via URLSearchParams).
 * - Requests time out, and results are cached in memory to avoid redundant calls.
 */
import { concentrationToAqi } from './aqi.js';

export const GEOCODE_URL = 'https://geocoding-api.open-meteo.com/v1/search';
export const AIR_URL = 'https://air-quality-api.open-meteo.com/v1/air-quality';

const REQUEST_TIMEOUT_MS = 10_000;
const CACHE_TTL_MS = 10 * 60 * 1000; // air-quality models update hourly
const MAX_CACHE_ENTRIES = 50;
const MAX_QUERY_LENGTH = 100;

const SUB_INDEX_FIELDS = Object.freeze({
  pm2_5: 'us_aqi_pm2_5',
  pm10: 'us_aqi_pm10',
  ozone: 'us_aqi_ozone',
  nitrogen_dioxide: 'us_aqi_nitrogen_dioxide',
  sulphur_dioxide: 'us_aqi_sulphur_dioxide',
  carbon_monoxide: 'us_aqi_carbon_monoxide',
});

const CONCENTRATION_FIELDS = Object.freeze(['pm2_5', 'pm10', 'ozone', 'nitrogen_dioxide']);

export class ApiError extends Error {
  constructor(message, { cause } = {}) {
    super(message, { cause });
    this.name = 'ApiError';
  }
}

/** Validate WGS84 coordinates. */
export function isValidCoordinate(lat, lon) {
  return (
    Number.isFinite(lat) && Number.isFinite(lon) &&
    lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180
  );
}

/** Trim and bound a place-name query; returns null if it is unusable. */
export function sanitizeQuery(query) {
  if (typeof query !== 'string') return null;
  // Strip control characters, collapse whitespace.
  const clean = query.replace(/[\u0000-\u001F\u007F]/g, '').replace(/\s+/g, ' ').trim();
  if (clean.length < 2) return null;
  return clean.slice(0, MAX_QUERY_LENGTH);
}

export function buildAirUrl(lat, lon) {
  const params = new URLSearchParams({
    latitude: lat.toFixed(3),
    longitude: lon.toFixed(3),
    current: ['us_aqi', ...Object.values(SUB_INDEX_FIELDS), ...CONCENTRATION_FIELDS].join(','),
    hourly: 'us_aqi,pm2_5',
    forecast_days: '2',
    timezone: 'auto',
  });
  return `${AIR_URL}?${params}`;
}

export function buildGeocodeUrl(query) {
  const params = new URLSearchParams({ name: query, count: '5', language: 'en', format: 'json' });
  return `${GEOCODE_URL}?${params}`;
}

/**
 * Create an API client. `fetchImpl` and `now` are injectable for testing.
 * @param {{ fetchImpl?: typeof fetch, now?: () => number }} [deps]
 */
export function createClient({ fetchImpl = globalThis.fetch?.bind(globalThis), now = Date.now } = {}) {
  /** @type {Map<string, { at: number, value: unknown }>} */
  const cache = new Map();

  async function getJson(url) {
    const hit = cache.get(url);
    if (hit && now() - hit.at < CACHE_TTL_MS) return hit.value;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let response;
    try {
      response = await fetchImpl(url, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
    } catch (err) {
      const reason = err?.name === 'AbortError' ? 'The request timed out.' : 'Network error.';
      throw new ApiError(`${reason} Please check your connection and try again.`, { cause: err });
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) {
      throw new ApiError(`The air-quality service returned an error (HTTP ${response.status}).`);
    }
    const value = await response.json();

    if (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value); // evict oldest
    cache.set(url, { at: now(), value });
    return value;
  }

  /**
   * Search for a city by name.
   * @returns {Promise<Array<{ name: string, label: string, latitude: number, longitude: number }>>}
   */
  async function searchPlaces(query) {
    const clean = sanitizeQuery(query);
    if (!clean) throw new ApiError('Please enter a city name (at least 2 characters).');
    const data = await getJson(buildGeocodeUrl(clean));
    return (data?.results ?? [])
      .filter((r) => isValidCoordinate(r.latitude, r.longitude) && typeof r.name === 'string')
      .map((r) => ({
        name: r.name,
        label: [r.name, r.admin1, r.country].filter(Boolean).join(', '),
        latitude: r.latitude,
        longitude: r.longitude,
      }));
  }

  /** Fetch and normalise current + hourly air quality for a coordinate. */
  async function getAirQuality(lat, lon) {
    if (!isValidCoordinate(lat, lon)) throw new ApiError('Invalid location coordinates.');
    const data = await getJson(buildAirUrl(lat, lon));
    return normalizeAirQuality(data);
  }

  return { searchPlaces, getAirQuality, clearCache: () => cache.clear() };
}

/**
 * Convert the provider payload into the shape the advisor expects.
 * Falls back to computing AQI from PM2.5 / PM10 if the provider omits `us_aqi`.
 */
export function normalizeAirQuality(data) {
  const c = data?.current;
  if (!c || typeof c.time !== 'string') throw new ApiError('Air-quality data is unavailable for this location.');

  const subIndices = {};
  for (const [key, field] of Object.entries(SUB_INDEX_FIELDS)) {
    if (Number.isFinite(c[field])) subIndices[key] = c[field];
  }
  if (!Number.isFinite(subIndices.pm2_5)) {
    const v = concentrationToAqi('pm2_5', c.pm2_5);
    if (v !== null) subIndices.pm2_5 = v;
  }
  if (!Number.isFinite(subIndices.pm10)) {
    const v = concentrationToAqi('pm10', c.pm10);
    if (v !== null) subIndices.pm10 = v;
  }

  const fallback = Math.max(-1, ...Object.values(subIndices));
  const aqi = Number.isFinite(c.us_aqi) ? c.us_aqi : fallback;
  if (!Number.isFinite(aqi) || aqi < 0) throw new ApiError('Air-quality data is unavailable for this location.');

  const times = data.hourly?.time ?? [];
  const aqis = data.hourly?.us_aqi ?? [];
  const pm25 = data.hourly?.pm2_5 ?? [];
  const hourly = times
    .map((time, i) => ({
      time,
      aqi: Number.isFinite(aqis[i]) ? aqis[i] : concentrationToAqi('pm2_5', pm25[i]),
    }))
    .filter((h) => typeof h.time === 'string' && Number.isFinite(h.aqi));

  const concentrations = {};
  for (const key of CONCENTRATION_FIELDS) {
    if (Number.isFinite(c[key])) concentrations[key] = c[key];
  }

  return { current: { time: c.time, aqi: Math.round(aqi), subIndices, concentrations }, hourly };
}
