/**
 * Lightweight, offline natural-language parser for questions such as
 * "Can I go for a 45 minute run at 6pm? I have asthma."
 * Rule-based on purpose: deterministic, private (nothing leaves the browser), and testable.
 */

export const MAX_QUESTION_LENGTH = 300;

/** Ordered: the first matching rule wins, so more specific phrases come first. */
const ACTIVITY_RULES = [
  ['kids_play', /\b(kids?|children|child|toddlers?|playground)\b/],
  ['indoor_workout', /\b(gym|yoga|treadmill|indoor(s)? (workout|exercise))\b/],
  ['run', /\b(run|running|jog|jogging|marathon|sprint)\b/],
  ['cycle', /\b(cycl\w*|bike|biking|bicycle|ride)\b/],
  ['sports', /\b(football|soccer|cricket|tennis|basketball|badminton|sports?|match)\b/],
  ['commute', /\b(commut\w*|office|work|college|school|drive|driving|bus|metro|train)\b/],
  ['errands', /\b(errands?|shop\w*|grocer\w*|market|pharmacy)\b/],
  ['walk', /\b(walk\w*|stroll|hike|hiking|dog)\b/],
  ['home', /\b(stay(ing)? (at )?home|indoors|open (the )?windows?)\b/],
];

const CONDITION_RULES = [
  ['respiratory', /\b(asthma\w*|copd|bronchitis|lung|wheez\w*|breathing)\b/],
  ['cardiac', /\b(heart|cardiac|blood pressure|hypertension)\b/],
  ['pregnancy', /\b(pregnan\w*|expecting)\b/],
];

const PART_OF_DAY = Object.freeze({ morning: 7, noon: 12, afternoon: 15, evening: 18, tonight: 20, night: 20 });

/** @returns {number | null} hour 0–23 */
function parseHour(text) {
  // "18:30", "6:15pm"
  let m = text.match(/\b([01]?\d|2[0-3]):([0-5]\d)\s*(am|pm)?\b/);
  if (m) return to24(Number(m[1]), m[3]);
  // "6pm", "6 pm", "at 6 am"
  m = text.match(/\b(1[0-2]|0?[1-9])\s*(am|pm)\b/);
  if (m) return to24(Number(m[1]), m[2]);
  // "at 7" — assume daytime: 1–6 → pm, 7–11 → am
  m = text.match(/\bat\s+(1[0-2]|0?[1-9])\b(?!\s*(min|hour|hr|h\b))/);
  if (m) {
    const h = Number(m[1]);
    return h <= 6 ? h + 12 : h;
  }
  for (const [word, hour] of Object.entries(PART_OF_DAY)) {
    if (new RegExp(`\\b${word}\\b`).test(text)) return hour;
  }
  return null;
}

function to24(hour, meridiem) {
  if (!meridiem) return hour;
  if (meridiem === 'am') return hour === 12 ? 0 : hour;
  return hour === 12 ? 12 : hour + 12;
}

/** @returns {number | null} minutes */
function parseDuration(text) {
  const m = text.match(/\b(\d{1,3}(?:\.\d)?|an?|half an?)\s*-?\s*(minutes?|mins?|hours?|hrs?|h)\b/);
  if (!m) return null;
  const qty = m[1].startsWith('half') ? 0.5 : /^an?$/.test(m[1]) ? 1 : Number(m[1]);
  const minutes = m[2].startsWith('m') ? qty : qty * 60;
  return minutes > 0 ? Math.round(minutes) : null;
}

/**
 * Parse a free-text question into structured intent.
 * Every field is optional — missing fields fall back to the form values.
 * @param {string} raw
 * @returns {{ activity: string | null, hour: number | null, durationMinutes: number | null, conditions: string[] }}
 */
export function parseQuestion(raw) {
  const empty = { activity: null, hour: null, durationMinutes: null, conditions: [] };
  if (typeof raw !== 'string') return empty;
  const text = raw.slice(0, MAX_QUESTION_LENGTH).toLowerCase().replace(/\s+/g, ' ').trim();
  if (!text) return empty;

  const activity = ACTIVITY_RULES.find(([, re]) => re.test(text))?.[0] ?? null;
  const conditions = CONDITION_RULES.filter(([, re]) => re.test(text)).map(([key]) => key);
  const now = /\b(right )?now\b|\bcurrently\b/.test(text);

  return {
    activity,
    hour: now ? null : parseHour(text),
    durationMinutes: parseDuration(text),
    conditions,
  };
}
