/**
 * DOM rendering. All dynamic text is set with textContent (never innerHTML),
 * so data from the network or the user can't inject markup.
 */
import { categorize } from './aqi.js';
import { upcoming } from './advisor.js';

/**
 * Tiny element factory.
 * @param {string} tag
 * @param {Record<string, string | boolean> | null} [attrs]
 * @param {...(Node | string | null | false)} children
 */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value === false || value == null) continue;
    if (key === 'class') el.className = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children) {
    if (child === null || child === false || child === undefined) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

/** Fill a <select> from a key → label map. */
export function fillSelect(select, options, selected) {
  select.replaceChildren(
    ...Object.entries(options).map(([value, label]) => h('option', { value, selected: value === selected }, label)),
  );
}

const VERDICT_ICONS = Object.freeze({ go: '✓', caution: '!', reschedule: '↻', avoid: '✕' });
const TREND_TEXT = Object.freeze({
  improving: { icon: '↘', text: 'Improving over the next 6 h' },
  worsening: { icon: '↗', text: 'Getting worse over the next 6 h' },
  stable: { icon: '→', text: 'Steady over the next 6 h' },
});
const REC_ICONS = Object.freeze({
  'best-window': '🕒', 'indoor-alt': '🏠', reduce: '🐢', mask: '😷', 'mask-gas': '😷', inhaler: '💨',
  cardiac: '❤️', pregnancy: '🤰', kids: '🧒', ozone: '🌅', traffic: '🌳', vehicle: '🚗', symptoms: '⚠️',
  'go-early': '⏩', windows: '🪟', ventilate: '🌬️', enjoy: '🌿',
});
const CATEGORY_BOUNDS = [0, 50, 100, 150, 200, 300, 500];

const hhmm = (iso) => iso.slice(11, 16);
const SVG_NS = 'http://www.w3.org/2000/svg';

function svg(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  el.append(...children);
  return el;
}

/** Position on the gauge: each EPA category gets an equal sixth of the arc. */
export function gaugeFraction(aqi) {
  const v = Math.min(500, Math.max(0, aqi));
  const i = Math.min(5, CATEGORY_BOUNDS.findIndex((b, k) => k > 0 && v <= b) - 1);
  const lo = CATEGORY_BOUNDS[i];
  const hi = CATEGORY_BOUNDS[i + 1];
  return (i + (v - lo) / (hi - lo)) / 6;
}

function gauge(aqi, cat) {
  const arc = 'M 20 100 A 80 80 0 0 1 180 100';
  const fill = svg('path', { d: arc, class: 'gauge-fill', pathLength: 100, 'stroke-dasharray': `${(gaugeFraction(aqi) * 100).toFixed(1)} 100` });
  const segments = ['good', 'moderate', 'usg', 'unhealthy', 'very-unhealthy', 'hazardous'].map((key, i) => {
    const a0 = Math.PI * (1 - i / 6);
    const a1 = Math.PI * (1 - (i + 1) / 6);
    const p = (a) => `${(100 + 92 * Math.cos(a)).toFixed(1)} ${(100 - 92 * Math.sin(a)).toFixed(1)}`;
    return svg('path', { d: `M ${p(a0)} A 92 92 0 0 1 ${p(a1)}`, class: `gauge-seg aqi-stroke-${key}` });
  });
  return svg('svg', { viewBox: '0 0 200 112', class: `gauge aqi-${cat.key}`, 'aria-hidden': 'true' },
    ...segments,
    svg('path', { d: arc, class: 'gauge-track' }),
    fill,
  );
}

/** Render the full advice view. */
export function renderAdvice(container, { place, air, result }) {
  const cat = result.category;
  const when = result.isForecast ? `Forecast for ${hhmm(result.time)}` : `Now · ${hhmm(air.current.time)} local time`;
  const verdict = result.verdict;
  const trend = TREND_TEXT[result.trend];

  const verdictCard = h('article', { class: `card verdict verdict-${verdict.code} span-2`, 'aria-labelledby': 'verdict-title' },
    h('div', { class: 'verdict-head' },
      h('span', { class: 'verdict-icon', 'aria-hidden': 'true' }, VERDICT_ICONS[verdict.code]),
      h('div', null,
        h('p', { class: 'eyebrow' }, `${result.activity.label} · ${result.durationMinutes} min`),
        h('h3', { id: 'verdict-title', class: 'verdict-title' }, verdict.title))),
    h('p', { class: 'verdict-summary' }, verdict.summary),
    h('ul', { class: 'pills', 'aria-label': 'Key facts' },
      h('li', { class: `pill risk-${result.risk.level}` }, `Personal risk: ${result.risk.label}`),
      result.sensitive && h('li', { class: 'pill' }, 'Sensitive group'),
      h('li', { class: 'pill' }, `${trend.icon} ${trend.text}`),
    ),
  );

  const aqiCard = h('article', { class: `card aqi-card aqi-${cat.key}`, 'aria-labelledby': 'aqi-title' },
    h('h3', { id: 'aqi-title', class: 'card-title' }, place.label),
    h('p', { class: 'muted small' }, when),
    h('div', { class: 'gauge-wrap' },
      gauge(result.aqi, cat),
      h('p', { class: 'gauge-value' },
        h('span', { class: 'aqi-number' }, String(result.aqi)),
        h('span', { class: 'aqi-unit' }, 'US AQI'))),
    h('p', { class: 'center' }, h('span', { class: `chip chip-${cat.key}` }, cat.label)),
    result.dominant && h('p', { class: 'center muted small' }, 'Main pollutant: ', h('strong', null, result.dominant.name)),
  );

  const bw = result.bestWindow;
  const windowCard = h('article', { class: 'card window-card', 'aria-labelledby': 'window-title' },
    h('h3', { id: 'window-title', class: 'card-title' }, 'Cleanest time today'),
    bw
      ? h('div', null,
        h('p', { class: 'window-time' }, bw.label),
        h('p', null, h('span', { class: `chip chip-${categorize(bw.avgAqi).key}` }, `AQI ${bw.avgAqi} · ${categorize(bw.avgAqi).label}`)),
        h('p', { class: 'muted small' }, `Verdict at that time: ${bw.verdict === 'go' ? 'Go ahead' : bw.verdict === 'caution' ? 'Go, with precautions' : bw.verdict === 'reschedule' ? 'Still not ideal' : 'Still unsafe'}`))
      : h('p', { class: 'muted' }, result.activity.outdoor ? 'Not enough forecast data for a daytime window.' : 'Your plan is indoors, so timing doesn\'t matter.'),
  );

  const recs = h('article', { class: 'card span-2', 'aria-labelledby': 'recs-title' },
    h('h3', { id: 'recs-title', class: 'card-title' }, 'What to do'),
    h('ol', { class: 'recs' }, ...result.recommendations.map((r) =>
      h('li', { 'data-id': r.id, class: r.priority <= 1 ? 'rec rec-top' : 'rec' },
        h('span', { class: 'rec-icon', 'aria-hidden': 'true' }, REC_ICONS[r.id] ?? '•'),
        h('span', null, r.text)))),
  );

  container.className = 'results-grid';
  container.replaceChildren(verdictCard, aqiCard, windowCard, recs, renderForecast(air), renderPollutants(air));
}

/** 24-hour bar chart with a text alternative table for screen readers. */
function renderForecast(air) {
  const slots = upcoming(air.hourly, air.current.time, 24);
  if (slots.length === 0) return h('p', { class: 'muted' }, 'No hourly forecast available.');

  const max = Math.max(150, ...slots.map((s) => s.aqi));
  const best = slots.reduce((a, b) => (b.aqi < a.aqi ? b : a));
  const worst = slots.reduce((a, b) => (b.aqi > a.aqi ? b : a));

  const bars = slots.map((s, i) => {
    const bar = h('span', { class: `bar aqi-bg-${categorize(s.aqi).key}` });
    bar.style.setProperty('--h', `${Math.max(4, (s.aqi / max) * 100)}%`);
    return h('li', { class: 'bar-slot', title: `${hhmm(s.time)}: AQI ${s.aqi}` },
      bar, h('span', { class: 'bar-label', 'aria-hidden': 'true' }, i % 3 === 0 ? hhmm(s.time).slice(0, 2) : ''));
  });

  const table = h('table', { class: 'visually-hidden' },
    h('caption', null, 'Hourly AQI forecast'),
    h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Time'), h('th', { scope: 'col' }, 'AQI'), h('th', { scope: 'col' }, 'Category'))),
    h('tbody', null, ...slots.map((s) => h('tr', null, h('td', null, hhmm(s.time)), h('td', null, String(s.aqi)), h('td', null, categorize(s.aqi).label)))),
  );

  return h('article', { class: 'card span-2', 'aria-labelledby': 'forecast-title' },
    h('h3', { id: 'forecast-title', class: 'card-title' }, 'Next 24 hours'),
    h('p', { class: 'muted' }, `Cleanest at ${hhmm(best.time)} (AQI ${best.aqi}); worst at ${hhmm(worst.time)} (AQI ${worst.aqi}).`),
    h('ol', { class: 'chart', 'aria-hidden': 'true' }, ...bars),
    table,
  );
}

const CONC_LABELS = Object.freeze({ pm2_5: 'PM2.5', pm10: 'PM10', ozone: 'O₃', nitrogen_dioxide: 'NO₂' });

function renderPollutants(air) {
  const entries = Object.entries(air.current.concentrations ?? {});
  if (entries.length === 0) return h('span', { hidden: true });
  return h('article', { class: 'card span-2', 'aria-labelledby': 'pollutants-title' },
    h('h3', { id: 'pollutants-title', class: 'card-title' }, 'Pollutant levels now'),
    h('dl', { class: 'pollutants' }, ...entries.map(([k, v]) => h('div', { class: 'pollutant' },
      h('dt', null, CONC_LABELS[k] ?? k),
      h('dd', null, `${Math.round(v * 10) / 10} µg/m³`)))),
  );
}

/** Update the live AQI orb in the hero. */
export function renderHeroStat({ place, result }) {
  const set = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
  set('hero-aqi', String(result.aqi));
  set('hero-cat', result.category.label);
  set('hero-place', `${place.label.split(',')[0]} · ${result.isForecast ? `forecast ${hhmm(result.time)}` : 'right now'}`);
  const verdict = document.getElementById('hero-verdict');
  if (verdict) {
    verdict.hidden = false;
    verdict.className = `hero-verdict verdict-${result.verdict.code}`;
    verdict.textContent = `${VERDICT_ICONS[result.verdict.code]}  ${result.verdict.title}`;
  }
}

export function renderMessage(container, text, kind = 'info') {
  container.className = kind === 'error' ? 'empty-state error' : 'empty-state';
  container.replaceChildren(h('p', { role: kind === 'error' ? 'alert' : null }, text));
}
