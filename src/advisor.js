/**
 * Decision engine: turns air-quality data + the user's personal context into a
 * clear verdict, a personal risk level, the best time window, and prioritised
 * recommendations. Pure and deterministic (no I/O, no Date.now()) so every rule
 * is covered by unit tests.
 */
import { categorize, dominantPollutant, POLLUTANT_NAMES } from './aqi.js';

/**
 * Supported activities. `exertion` drives breathing rate (and therefore dose):
 * high = 0, moderate = -1, low = -2 in the scoring formula.
 */
export const ACTIVITIES = Object.freeze({
  run: { label: 'Running / jogging', exertion: 'high', outdoor: true },
  cycle: { label: 'Cycling', exertion: 'high', outdoor: true },
  sports: { label: 'Outdoor sports', exertion: 'high', outdoor: true },
  walk: { label: 'Walking', exertion: 'moderate', outdoor: true },
  commute: { label: 'Commuting', exertion: 'moderate', outdoor: true, nearTraffic: true },
  kids_play: { label: "Kids' outdoor play", exertion: 'moderate', outdoor: true },
  errands: { label: 'Short errands', exertion: 'low', outdoor: true },
  indoor_workout: { label: 'Indoor workout', exertion: 'high', outdoor: false },
  home: { label: 'Staying home', exertion: 'low', outdoor: false },
});

export const CONDITIONS = Object.freeze({
  respiratory: 'Asthma / COPD / lung condition',
  cardiac: 'Heart condition',
  pregnancy: 'Pregnancy',
});

export const AGE_GROUPS = Object.freeze({
  child: 'Child (under 14)',
  adult: 'Adult (14–64)',
  senior: 'Older adult (65+)',
});

const VERDICT_RANK = Object.freeze({ go: 0, caution: 1, reschedule: 2, avoid: 3 });
/** True when verdict `a` is strictly safer than verdict `b`. */
export const isBetter = (a, b) => VERDICT_RANK[a] < VERDICT_RANK[b];

const EXERTION_WEIGHT = Object.freeze({ high: 0, moderate: -1, low: -2 });

const RISK_LABELS = Object.freeze(['Low', 'Moderate', 'Elevated', 'High', 'Very high', 'Severe']);

export const VERDICTS = Object.freeze({
  go: { code: 'go', title: 'Go ahead' },
  caution: { code: 'caution', title: 'Go, with precautions' },
  reschedule: { code: 'reschedule', title: 'Reschedule or move indoors' },
  avoid: { code: 'avoid', title: 'Avoid outdoor activity' },
});

/** Outdoor windows are only suggested between these local hours (inclusive start, exclusive end). */
const DAYTIME = Object.freeze({ start: 5, end: 22 });
const TREND_THRESHOLD = 15;
const LOOKAHEAD_HOURS = 24;

/**
 * Normalise and validate a user profile. Unknown values fall back to safe defaults.
 * @param {{ ageGroup?: string, conditions?: Iterable<string> }} [profile]
 */
export function normalizeProfile(profile = {}) {
  const ageGroup = Object.hasOwn(AGE_GROUPS, profile.ageGroup) ? profile.ageGroup : 'adult';
  const conditions = [...new Set(profile.conditions ?? [])].filter((c) => Object.hasOwn(CONDITIONS, c));
  return { ageGroup, conditions };
}

/** Sensitive groups as defined by the EPA AQI guidance. */
export function isSensitive(profile) {
  const p = normalizeProfile(profile);
  return p.ageGroup !== 'adult' || p.conditions.length > 0;
}

/**
 * Personal risk level 0–5: the AQI category, raised by one step for sensitive
 * groups once air is no longer "Good".
 */
export function personalRiskLevel(aqi, profile) {
  const { level } = categorize(aqi);
  const bump = isSensitive(profile) && level >= 1 ? 1 : 0;
  return Math.min(5, level + bump);
}

/**
 * Score an outdoor plan and map it to a verdict code.
 * @returns {'go' | 'caution' | 'reschedule' | 'avoid'}
 */
export function verdictFor(aqi, profile, activityKey, durationMinutes) {
  const activity = ACTIVITIES[activityKey] ?? ACTIVITIES.walk;
  if (!activity.outdoor) return 'go';
  const score =
    personalRiskLevel(aqi, profile) +
    EXERTION_WEIGHT[activity.exertion] +
    (durationMinutes > 60 ? 1 : 0);
  if (score <= 1) return 'go';
  if (score === 2) return 'caution';
  if (score === 3) return 'reschedule';
  return 'avoid';
}

const hourOf = (isoLocal) => Number.parseInt(isoLocal.slice(11, 13), 10);
const average = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const pad = (n) => String(n).padStart(2, '0');

/**
 * Forecast entries from the current hour onward (local time strings compare lexicographically).
 * @param {Array<{ time: string, aqi: number }>} hourly
 * @param {string} nowIso local ISO time, e.g. "2026-11-29T14:15"
 */
export function upcoming(hourly, nowIso, hours = LOOKAHEAD_HOURS) {
  const currentHour = `${nowIso.slice(0, 13)}:00`;
  return (hourly ?? [])
    .filter((h) => h && typeof h.time === 'string' && Number.isFinite(h.aqi) && h.time >= currentHour)
    .slice(0, hours);
}

/**
 * Find the contiguous daytime window with the lowest average AQI.
 * Ties resolve to the earliest window.
 * @returns {{ start: string, endHour: number, startHour: number, avgAqi: number } | null}
 */
export function findBestWindow(hourly, nowIso, durationMinutes) {
  const slots = upcoming(hourly, nowIso);
  const span = Math.max(1, Math.ceil(durationMinutes / 60));
  let best = null;
  for (let i = 0; i + span <= slots.length; i += 1) {
    const window = slots.slice(i, i + span);
    const startHour = hourOf(window[0].time);
    const endHour = startHour + span;
    const contiguous = window.every((w, k) => hourOf(w.time) === (startHour + k) % 24);
    if (!contiguous || startHour < DAYTIME.start || endHour > DAYTIME.end) continue;
    const avgAqi = Math.round(average(window.map((w) => w.aqi)));
    if (!best || avgAqi < best.avgAqi) {
      best = { start: window[0].time, startHour, endHour, avgAqi };
    }
  }
  return best;
}

/** Compare the next 6 hours against now. */
export function trendOf(currentAqi, hourly, nowIso) {
  const next = upcoming(hourly, nowIso, 7).slice(1).map((h) => h.aqi);
  if (next.length === 0 || !Number.isFinite(currentAqi)) return 'stable';
  const diff = average(next) - currentAqi;
  if (diff > TREND_THRESHOLD) return 'worsening';
  if (diff < -TREND_THRESHOLD) return 'improving';
  return 'stable';
}

/** AQI forecast for the next occurrence of `hour` (0–23), or null. */
export function aqiAtHour(hourly, nowIso, hour) {
  const slot = upcoming(hourly, nowIso).find((h) => hourOf(h.time) === hour);
  return slot ? { aqi: slot.aqi, time: slot.time } : null;
}

export const formatWindow = (w) => `${pad(w.startHour)}:00–${pad(w.endHour % 24)}:00`;

const PARTICULATES = new Set(['pm2_5', 'pm10']);
const TRAFFIC_GASES = new Set(['nitrogen_dioxide', 'carbon_monoxide']);

/**
 * Build prioritised, de-duplicated recommendations. Lower priority number = more important.
 */
function buildRecommendations(ctx) {
  const { aqi, level, verdict, activity, profile, dominant, trend, bestWindow, windowVerdict } = ctx;
  const recs = [];
  const add = (id, priority, text) => recs.push({ id, priority, text });
  const outdoor = activity.outdoor;

  if (outdoor && verdict !== 'go' && bestWindow && isBetter(windowVerdict, verdict)) {
    add('best-window', 1, `Better time today: ${formatWindow(bestWindow)} (forecast AQI ${bestWindow.avgAqi}).`);
  }
  if (outdoor && (verdict === 'reschedule' || verdict === 'avoid')) {
    add('indoor-alt', 2, `Swap to an indoor alternative${activity.exertion === 'high' ? ' such as a gym or home workout' : ''}.`);
  }
  if (outdoor && verdict === 'caution') {
    add('reduce', 2, 'Keep the effort lighter and shorter than usual, and take breaks.');
  }
  if (outdoor && level >= 3 && PARTICULATES.has(dominant)) {
    add('mask', 2, 'Wear a well-fitted N95 / FFP2 mask outdoors — it filters fine particles.');
  } else if (outdoor && level >= 3 && dominant && !PARTICULATES.has(dominant)) {
    add('mask-gas', 3, 'Masks do little against gases like ozone or NO₂ — limiting time outside matters more.');
  }
  if (profile.conditions.includes('respiratory') && level >= 2) {
    add('inhaler', 1, 'Carry your reliever inhaler and follow your asthma / COPD action plan.');
  }
  if (profile.conditions.includes('cardiac') && level >= 2) {
    add('cardiac', 1, 'Stop and seek care if you notice chest pain, palpitations or unusual fatigue.');
  }
  if (profile.conditions.includes('pregnancy') && level >= 2) {
    add('pregnancy', 3, 'Limit prolonged outdoor exposure — fine particles are linked to pregnancy risks.');
  }
  if (activity === ACTIVITIES.kids_play && level >= 2) {
    add('kids', 2, 'Keep play calm and close to home, or move it indoors.');
  }
  if (outdoor && dominant === 'ozone' && level >= 2) {
    add('ozone', 3, 'Ozone usually peaks in the afternoon — mornings tend to be cleaner.');
  }
  if (outdoor && (TRAFFIC_GASES.has(dominant) || activity.nearTraffic) && level >= 1) {
    add('traffic', 3, 'Choose routes through parks or quiet streets — pollution is highest beside busy roads.');
  }
  if (activity.nearTraffic && level >= 2) {
    add('vehicle', 4, 'In a car, keep windows closed and switch ventilation to recirculate.');
  }
  if (outdoor && level >= 3) {
    add('symptoms', 4, 'Head indoors if you start coughing, wheezing or feel short of breath.');
  }
  if (outdoor && verdict === 'go' && trend === 'worsening') {
    add('go-early', 2, 'Air is expected to get worse over the next few hours — go sooner rather than later.');
  }
  if (aqi > 100) {
    add('windows', 4, 'Keep windows closed and run a HEPA air purifier if you have one.');
  } else if (aqi <= 50) {
    add('ventilate', 5, 'Good moment to open windows and air out your home.');
  }
  if (recs.length === 0) {
    add('enjoy', 5, 'Air quality is fine for your plans — enjoy it.');
  }
  return recs.sort((a, b) => a.priority - b.priority);
}

/**
 * Main entry point.
 * @param {object} input
 * @param {{ aqi: number, time: string, subIndices?: Record<string, number> }} input.current
 * @param {Array<{ time: string, aqi: number }>} input.hourly
 * @param {{ ageGroup?: string, conditions?: string[] }} input.profile
 * @param {{ activity?: string, durationMinutes?: number, hour?: number | null }} input.plan
 */
export function assess({ current, hourly = [], profile: rawProfile, plan = {} }) {
  if (!current || !Number.isFinite(current.aqi) || typeof current.time !== 'string') {
    throw new TypeError('assess() requires current.aqi (number) and current.time (ISO string)');
  }
  const activityKey = Object.hasOwn(ACTIVITIES, plan.activity) ? plan.activity : 'walk';
  // Kids' play is judged for the child who is breathing the air, not the adult asking.
  const baseProfile = normalizeProfile(rawProfile);
  const profile = activityKey === 'kids_play' ? { ...baseProfile, ageGroup: 'child' } : baseProfile;
  const activity = ACTIVITIES[activityKey];
  const durationMinutes = clampDuration(plan.durationMinutes);

  // If the user asked about a specific hour, judge the forecast for that hour.
  let target = { aqi: current.aqi, time: current.time, isForecast: false };
  if (Number.isInteger(plan.hour) && plan.hour >= 0 && plan.hour <= 23) {
    const forecast = aqiAtHour(hourly, current.time, plan.hour);
    if (forecast && forecast.time.slice(0, 13) !== current.time.slice(0, 13)) {
      target = { ...forecast, isForecast: true };
    }
  }

  const aqi = Math.round(target.aqi);
  const category = categorize(aqi);
  const level = personalRiskLevel(aqi, profile);
  const verdict = verdictFor(aqi, profile, activityKey, durationMinutes);
  const dominant = dominantPollutant(current.subIndices ?? {});
  const trend = trendOf(current.aqi, hourly, current.time);
  const bestWindow = activity.outdoor ? findBestWindow(hourly, current.time, durationMinutes) : null;
  const windowVerdict = bestWindow
    ? verdictFor(bestWindow.avgAqi, profile, activityKey, durationMinutes)
    : null;

  return {
    aqi,
    time: target.time,
    isForecast: target.isForecast,
    category,
    sensitive: isSensitive(profile),
    risk: { level, label: RISK_LABELS[level] },
    activity: { key: activityKey, ...activity },
    durationMinutes,
    verdict: { ...VERDICTS[verdict], title: verdictTitle(verdict, activityKey, aqi), summary: summarize({ verdict, activity, aqi, category, bestWindow, windowVerdict, at: target.isForecast ? target.time.slice(11, 16) : null }) },
    dominant: dominant ? { key: dominant, name: POLLUTANT_NAMES[dominant] ?? dominant } : null,
    trend,
    bestWindow: bestWindow ? { ...bestWindow, label: formatWindow(bestWindow), verdict: windowVerdict } : null,
    recommendations: buildRecommendations({
      aqi, level, verdict, activity, profile, dominant, trend, bestWindow, windowVerdict,
    }),
  };
}

export function clampDuration(minutes) {
  const n = Number(minutes);
  if (!Number.isFinite(n) || n <= 0) return 30;
  return Math.min(480, Math.max(5, Math.round(n)));
}

/** Indoor plans get a title that answers the real question (e.g. "should I open the windows?"). */
function verdictTitle(verdict, activityKey, aqi) {
  if (activityKey === 'home') {
    if (aqi > 100) return 'Stay in, keep windows closed';
    if (aqi > 50) return 'Fine indoors, ventilate briefly';
    return 'Open the windows, air is clean';
  }
  if (activityKey === 'indoor_workout') return 'Fine indoors';
  return VERDICTS[verdict].title;
}

function summarize({ verdict, activity, aqi, category, bestWindow, windowVerdict, at }) {
  const what = activity.label.toLowerCase();
  const when = at ? `at ${at}` : 'right now';
  if (!activity.outdoor) {
    const windows = aqi > 100
      ? 'Keep windows shut; outdoor air would make indoor air worse.'
      : aqi > 50
        ? 'Airing out for 10–15 minutes is fine; avoid leaving windows open for long.'
        : 'Outdoor air is clean, so a good time to open windows.';
    return `Outdoor AQI is ${aqi} (${category.label}). ${windows}`;
  }
  const base = {
    go: `Air quality (AQI ${aqi}, ${category.label}) is fine for ${what}.`,
    caution: `${activity.label} is OK at AQI ${aqi} (${category.label}), but take precautions.`,
    reschedule: `AQI ${aqi} (${category.label}) is too high for ${what} ${when} at your sensitivity level.`,
    avoid: `AQI ${aqi} (${category.label}) is unsafe for ${what} for you ${when}.`,
  }[verdict];
  const better = bestWindow && windowVerdict && isBetter(windowVerdict, verdict);
  return better ? `${base} ${formatWindow(bestWindow)} looks better.` : base;
}
