import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  assess, verdictFor, personalRiskLevel, isSensitive, normalizeProfile,
  findBestWindow, trendOf, aqiAtHour, clampDuration, upcoming,
} from '../src/advisor.js';

const healthy = { ageGroup: 'adult', conditions: [] };
const asthmatic = { ageGroup: 'adult', conditions: ['respiratory'] };

/** Build a 24h local forecast starting at 2026-11-29T00:00 from an array of AQIs. */
function forecast(aqis, day = '2026-11-29') {
  return aqis.map((aqi, h) => ({ time: `${day}T${String(h).padStart(2, '0')}:00`, aqi }));
}

describe('profile handling', () => {
  test('unknown values fall back to safe defaults', () => {
    assert.deepEqual(normalizeProfile({ ageGroup: 'alien', conditions: ['respiratory', 'x', 'respiratory'] }), {
      ageGroup: 'adult', conditions: ['respiratory'],
    });
    assert.deepEqual(normalizeProfile(), { ageGroup: 'adult', conditions: [] });
  });

  test('children, older adults and people with conditions are sensitive', () => {
    assert.equal(isSensitive(healthy), false);
    assert.equal(isSensitive({ ageGroup: 'child' }), true);
    assert.equal(isSensitive({ ageGroup: 'senior' }), true);
    assert.equal(isSensitive(asthmatic), true);
  });

  test('sensitive groups get a one-step higher personal risk once air is not Good', () => {
    assert.equal(personalRiskLevel(40, asthmatic), 0);
    assert.equal(personalRiskLevel(80, healthy), 1);
    assert.equal(personalRiskLevel(80, asthmatic), 2);
    assert.equal(personalRiskLevel(400, asthmatic), 5);
  });
});

describe('verdict rules', () => {
  test('healthy adult running', () => {
    assert.equal(verdictFor(40, healthy, 'run', 30), 'go');
    assert.equal(verdictFor(80, healthy, 'run', 30), 'go');
    assert.equal(verdictFor(130, healthy, 'run', 30), 'caution');
    assert.equal(verdictFor(180, healthy, 'run', 30), 'reschedule');
    assert.equal(verdictFor(250, healthy, 'run', 30), 'avoid');
  });

  test('asthma makes the same run riskier', () => {
    assert.equal(verdictFor(80, asthmatic, 'run', 30), 'caution');
    assert.equal(verdictFor(130, asthmatic, 'run', 30), 'reschedule');
  });

  test('lower exertion tolerates worse air', () => {
    assert.equal(verdictFor(180, healthy, 'walk', 30), 'caution');
    assert.equal(verdictFor(180, healthy, 'errands', 15), 'go');
  });

  test('long sessions (> 60 min) increase the dose', () => {
    assert.equal(verdictFor(130, healthy, 'run', 30), 'caution');
    assert.equal(verdictFor(130, healthy, 'run', 90), 'reschedule');
  });

  test('indoor activities are always OK', () => {
    assert.equal(verdictFor(450, asthmatic, 'indoor_workout', 60), 'go');
  });

  test('unknown activity falls back to walking', () => {
    assert.equal(verdictFor(180, healthy, 'teleport', 30), verdictFor(180, healthy, 'walk', 30));
  });
});

describe('forecast helpers', () => {
  const hourly = forecast([
    200, 200, 200, 200, 200, 200, 90, 60, 70, 150, 160, 170,
    180, 190, 200, 210, 220, 230, 240, 250, 260, 270, 280, 290,
  ]);

  test('upcoming starts at the current hour', () => {
    const next = upcoming(hourly, '2026-11-29T06:40');
    assert.equal(next[0].time, '2026-11-29T06:00');
  });

  test('findBestWindow finds the cleanest daytime slot', () => {
    const w = findBestWindow(hourly, '2026-11-29T00:10', 60);
    assert.equal(w.startHour, 7);
    assert.equal(w.avgAqi, 60);
  });

  test('findBestWindow averages multi-hour windows', () => {
    const w = findBestWindow(hourly, '2026-11-29T00:10', 120);
    assert.equal(w.startHour, 7); // 60+70 = 65 avg beats 90+60 = 75
    assert.equal(w.avgAqi, 65);
  });

  test('findBestWindow skips night hours and returns null with no data', () => {
    const night = forecast(Array(24).fill(100).map((v, h) => (h < 5 ? 10 : v)));
    assert.equal(findBestWindow(night, '2026-11-29T00:00', 60).startHour, 5);
    assert.equal(findBestWindow([], '2026-11-29T00:00', 60), null);
  });

  test('trend detects improving and worsening air', () => {
    assert.equal(trendOf(200, hourly, '2026-11-29T05:00'), 'improving');
    assert.equal(trendOf(150, hourly, '2026-11-29T09:00'), 'worsening');
    assert.equal(trendOf(100, [], '2026-11-29T09:00'), 'stable');
  });

  test('aqiAtHour returns the next occurrence of an hour', () => {
    assert.deepEqual(aqiAtHour(hourly, '2026-11-29T05:00', 7), { aqi: 60, time: '2026-11-29T07:00' });
    assert.equal(aqiAtHour(hourly, '2026-11-29T05:00', 3), null);
  });

  test('clampDuration bounds input', () => {
    assert.equal(clampDuration('abc'), 30);
    assert.equal(clampDuration(1), 5);
    assert.equal(clampDuration(10_000), 480);
    assert.equal(clampDuration(45.4), 45);
  });
});

describe('assess()', () => {
  const hourly = forecast([
    220, 220, 220, 220, 220, 220, 120, 70, 80, 150, 160, 170,
    180, 190, 200, 210, 220, 230, 240, 250, 260, 270, 280, 290,
  ]);
  const current = { time: '2026-11-29T05:20', aqi: 220, subIndices: { pm2_5: 220, ozone: 40 } };

  test('recommends a better window and mask on a bad-air morning', () => {
    const r = assess({ current, hourly, profile: asthmatic, plan: { activity: 'run', durationMinutes: 45 } });
    assert.equal(r.verdict.code, 'avoid');
    assert.equal(r.risk.label, 'Severe');
    assert.equal(r.dominant.key, 'pm2_5');
    assert.equal(r.bestWindow.startHour, 7);
    const ids = r.recommendations.map((x) => x.id);
    for (const id of ['best-window', 'mask', 'inhaler', 'indoor-alt', 'windows']) assert.ok(ids.includes(id), id);
    assert.match(r.verdict.summary, /07:00–08:00 looks better/);
  });

  test('recommendations are sorted by priority', () => {
    const r = assess({ current, hourly, profile: asthmatic, plan: { activity: 'run' } });
    const priorities = r.recommendations.map((x) => x.priority);
    assert.deepEqual(priorities, [...priorities].sort((a, b) => a - b));
  });

  test('a question about a specific hour uses that hour\'s forecast', () => {
    const r = assess({ current, hourly, profile: healthy, plan: { activity: 'walk', hour: 7 } });
    assert.equal(r.isForecast, true);
    assert.equal(r.aqi, 70);
    assert.equal(r.verdict.code, 'go');
  });

  test('clean air gives a simple go with a ventilation tip', () => {
    const clean = { time: '2026-11-29T08:00', aqi: 30, subIndices: { pm2_5: 30 } };
    const r = assess({ current: clean, hourly: forecast(Array(24).fill(30)), profile: healthy, plan: { activity: 'run' } });
    assert.equal(r.verdict.code, 'go');
    assert.ok(r.recommendations.some((x) => x.id === 'ventilate'));
    assert.ok(!r.recommendations.some((x) => x.id === 'best-window'));
  });

  test('indoor plans never get an outdoor best window', () => {
    const r = assess({ current, hourly, profile: healthy, plan: { activity: 'home' } });
    assert.equal(r.verdict.code, 'go');
    assert.equal(r.bestWindow, null);
  });

  test('ozone-dominated air suggests mornings and warns masks do not help', () => {
    const ozone = { time: '2026-11-29T13:00', aqi: 170, subIndices: { ozone: 170, pm2_5: 40 } };
    const r = assess({ current: ozone, hourly: [], profile: healthy, plan: { activity: 'run' } });
    const ids = r.recommendations.map((x) => x.id);
    assert.ok(ids.includes('ozone'));
    assert.ok(ids.includes('mask-gas'));
    assert.ok(!ids.includes('mask'));
  });

  test('rejects missing current data', () => {
    assert.throws(() => assess({ current: { aqi: 'x' } }), TypeError);
    assert.throws(() => assess({}), TypeError);
  });
});

test('forecast summaries mention the asked-about time, not "right now"', () => {
  const hourly = Array.from({ length: 24 }, (_, h) => ({ time: `2026-11-29T${String(h).padStart(2, '0')}:00`, aqi: 260 }));
  const current = { time: '2026-11-29T05:00', aqi: 260, subIndices: { pm2_5: 260 } };
  const later = assess({ current, hourly, profile: { ageGroup: 'adult' }, plan: { activity: 'run', hour: 9 } });
  assert.match(later.verdict.summary, /at 09:00/);
  const now = assess({ current, hourly, profile: { ageGroup: 'adult' }, plan: { activity: 'run' } });
  assert.match(now.verdict.summary, /right now/);
});

describe('context-specific behaviour', () => {
  const day = (aqi) => Array.from({ length: 24 }, (_, h) => ({ time: `2026-11-29T${String(h).padStart(2, '0')}:00`, aqi }));
  const run = (aqi, plan, profile = { ageGroup: 'adult' }, sub = { pm2_5: aqi }, time = '2026-11-29T10:00', hourly = day(aqi)) =>
    assess({ current: { time, aqi, subIndices: sub }, hourly, profile, plan });

  test("kids' play is judged with a child's sensitivity even when an adult asks", () => {
    const r = run(80, { activity: 'kids_play', durationMinutes: 60 });
    assert.equal(r.sensitive, true);
    assert.equal(r.risk.label, 'Elevated');
    assert.ok(r.recommendations.some((x) => x.id === 'kids'));
  });

  test('staying home answers the windows question', () => {
    assert.equal(run(30, { activity: 'home' }).verdict.title, 'Open the windows, air is clean');
    assert.equal(run(80, { activity: 'home' }).verdict.title, 'Fine indoors, ventilate briefly');
    const bad = run(180, { activity: 'home' });
    assert.equal(bad.verdict.title, 'Stay in, keep windows closed');
    assert.match(bad.verdict.summary, /Keep windows shut/);
    assert.equal(run(180, { activity: 'indoor_workout' }).verdict.title, 'Fine indoors');
  });

  test('heart condition and pregnancy add targeted warnings', () => {
    const ids = run(130, { activity: 'walk' }, { ageGroup: 'adult', conditions: ['cardiac', 'pregnancy'] }).recommendations.map((x) => x.id);
    assert.ok(ids.includes('cardiac'));
    assert.ok(ids.includes('pregnancy'));
  });

  test('commuters get traffic and in-car advice; NO₂ triggers route advice', () => {
    const commute = run(130, { activity: 'commute' }).recommendations.map((x) => x.id);
    assert.ok(commute.includes('traffic') && commute.includes('vehicle'));
    const no2 = run(80, { activity: 'walk' }, undefined, { nitrogen_dioxide: 80 }).recommendations.map((x) => x.id);
    assert.ok(no2.includes('traffic'));
  });

  test('"go sooner" appears when air is fine now but worsening', () => {
    const rising = Array.from({ length: 24 }, (_, h) => ({ time: `2026-11-29T${String(h).padStart(2, '0')}:00`, aqi: 30 + Math.max(0, h - 10) * 20 }));
    const r = run(30, { activity: 'walk' }, undefined, { pm2_5: 30 }, '2026-11-29T10:00', rising);
    assert.equal(r.verdict.code, 'go');
    assert.equal(r.trend, 'worsening');
    assert.ok(r.recommendations.some((x) => x.id === 'go-early'));
  });
});
