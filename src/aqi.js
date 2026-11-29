/**
 * US EPA Air Quality Index helpers.
 *
 * Breakpoints follow the EPA Technical Assistance Document (May 2024 revision,
 * which lowered the PM2.5 "Good" ceiling to 9.0 µg/m³ and merged the top bands).
 * Pure functions only — no I/O — so they are trivially unit-testable.
 */

/** @typedef {{ cLow: number, cHigh: number, iLow: number, iHigh: number }} Breakpoint */

/** @type {Readonly<Record<'pm2_5' | 'pm10', ReadonlyArray<Breakpoint>>>} */
export const BREAKPOINTS = Object.freeze({
  pm2_5: Object.freeze([
    { cLow: 0.0, cHigh: 9.0, iLow: 0, iHigh: 50 },
    { cLow: 9.1, cHigh: 35.4, iLow: 51, iHigh: 100 },
    { cLow: 35.5, cHigh: 55.4, iLow: 101, iHigh: 150 },
    { cLow: 55.5, cHigh: 125.4, iLow: 151, iHigh: 200 },
    { cLow: 125.5, cHigh: 225.4, iLow: 201, iHigh: 300 },
    { cLow: 225.5, cHigh: 325.4, iLow: 301, iHigh: 500 },
  ]),
  pm10: Object.freeze([
    { cLow: 0, cHigh: 54, iLow: 0, iHigh: 50 },
    { cLow: 55, cHigh: 154, iLow: 51, iHigh: 100 },
    { cLow: 155, cHigh: 254, iLow: 101, iHigh: 150 },
    { cLow: 255, cHigh: 354, iLow: 151, iHigh: 200 },
    { cLow: 355, cHigh: 424, iLow: 201, iHigh: 300 },
    { cLow: 425, cHigh: 604, iLow: 301, iHigh: 500 },
  ]),
});

/** Concentration truncation rules from the EPA guidance. */
const TRUNCATE = Object.freeze({
  pm2_5: (c) => Math.floor(c * 10) / 10,
  pm10: (c) => Math.floor(c),
});

/**
 * Convert a pollutant concentration (µg/m³) to its AQI sub-index.
 * @param {'pm2_5' | 'pm10'} pollutant
 * @param {number} concentration
 * @returns {number | null} integer AQI, or null when the input is unusable
 */
export function concentrationToAqi(pollutant, concentration) {
  const table = BREAKPOINTS[pollutant];
  if (!table || !Number.isFinite(concentration) || concentration < 0) return null;

  const c = TRUNCATE[pollutant](concentration);
  const top = table[table.length - 1];
  if (c > top.cHigh) return top.iHigh; // beyond the index: report the ceiling

  const bp = table.find((b) => c <= b.cHigh);
  const aqi = ((bp.iHigh - bp.iLow) / (bp.cHigh - bp.cLow)) * (c - bp.cLow) + bp.iLow;
  return Math.round(aqi);
}

/**
 * @typedef {object} AqiCategory
 * @property {number} level 0 (Good) … 5 (Hazardous)
 * @property {string} label Human-readable category name
 * @property {string} key  CSS-friendly slug
 */

/** @type {ReadonlyArray<{ max: number } & AqiCategory>} */
const CATEGORIES = Object.freeze([
  { max: 50, level: 0, key: 'good', label: 'Good' },
  { max: 100, level: 1, key: 'moderate', label: 'Moderate' },
  { max: 150, level: 2, key: 'usg', label: 'Unhealthy for Sensitive Groups' },
  { max: 200, level: 3, key: 'unhealthy', label: 'Unhealthy' },
  { max: 300, level: 4, key: 'very-unhealthy', label: 'Very Unhealthy' },
  { max: Infinity, level: 5, key: 'hazardous', label: 'Hazardous' },
]);

/**
 * Map an AQI value to its EPA category.
 * @param {number} aqi
 * @returns {AqiCategory}
 */
export function categorize(aqi) {
  const value = Number.isFinite(aqi) ? Math.max(0, aqi) : 0;
  const { level, key, label } = CATEGORIES.find((c) => value <= c.max);
  return { level, key, label };
}

/** Friendly names for pollutant codes used by the data provider. */
export const POLLUTANT_NAMES = Object.freeze({
  pm2_5: 'Fine particles (PM2.5)',
  pm10: 'Coarse particles (PM10)',
  ozone: 'Ozone (O₃)',
  nitrogen_dioxide: 'Nitrogen dioxide (NO₂)',
  sulphur_dioxide: 'Sulphur dioxide (SO₂)',
  carbon_monoxide: 'Carbon monoxide (CO)',
});

/**
 * Pick the pollutant with the highest AQI sub-index.
 * @param {Record<string, number | null | undefined>} subIndices pollutant → sub-index
 * @returns {string | null} pollutant key, or null if none are valid
 */
export function dominantPollutant(subIndices) {
  let best = null;
  let bestValue = -1;
  for (const [key, value] of Object.entries(subIndices ?? {})) {
    if (Number.isFinite(value) && value > bestValue) {
      best = key;
      bestValue = value;
    }
  }
  return best;
}
