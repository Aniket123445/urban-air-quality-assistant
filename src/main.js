/**
 * App controller: wires the form to the data client, the intent parser and the
 * decision engine. Keeps state minimal and re-uses fetched data when only the
 * profile or plan changes.
 */
import { ACTIVITIES, AGE_GROUPS, CONDITIONS, assess, clampDuration } from './advisor.js';
import { createClient, ApiError } from './api.js';
import { parseQuestion } from './intent.js';
import { fillSelect, h, renderAdvice, renderHeroStat, renderMessage } from './ui.js';
import { createHaze } from './haze.js';

const STORAGE_KEY = 'uaqa:v1';
const client = createClient();
const haze = createHaze(document.getElementById('haze'));

const $ = (id) => document.getElementById(id);
const els = {
  form: $('assistant-form'),
  askForm: $('ask-form'),
  city: $('city'),
  searchBtn: $('search-btn'),
  geoBtn: $('geo-btn'),
  placeResults: $('place-results'),
  placeSelect: $('place-select'),
  locationStatus: $('location-status'),
  ageGroup: $('age-group'),
  conditions: $('conditions'),
  activity: $('activity'),
  duration: $('duration'),
  when: $('when'),
  question: $('question'),
  questionStatus: $('question-status'),
  results: $('results'),
  resultsBody: $('results-body'),
  submitBtn: $('submit-btn'),
};

/** @type {{ place: { label: string, latitude: number, longitude: number } | null, places: any[], air: any }} */
const state = { place: null, places: [], air: null };
/** Monotonic counters so a slow, older response can never overwrite a newer one. */
let searchSeq = 0;
let refreshSeq = 0;

// ---------- persistence (per-device convenience only; failures are harmless) ----------

function loadSaved() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') ?? {};
  } catch {
    return {};
  }
}

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ place: state.place, ...readProfile(), ...readPlan() }));
  } catch {
    /* storage unavailable (private mode etc.) — ignore */
  }
}

// ---------- form helpers ----------

function buildForm(saved) {
  fillSelect(els.ageGroup, AGE_GROUPS, saved.ageGroup ?? 'adult');
  fillSelect(els.activity, Object.fromEntries(Object.entries(ACTIVITIES).map(([k, v]) => [k, v.label])), saved.activity ?? 'walk');

  const hours = { '': 'Now' };
  for (let i = 0; i < 24; i += 1) hours[String(i)] = `${String(i).padStart(2, '0')}:00`;
  fillSelect(els.when, hours, '');

  const savedConditions = new Set(saved.conditions ?? []);
  els.conditions.replaceChildren(...Object.entries(CONDITIONS).map(([value, label]) => {
    const id = `cond-${value}`;
    return h('div', { class: 'check' },
      h('input', { type: 'checkbox', id, name: 'conditions', value, checked: savedConditions.has(value) }),
      h('label', { for: id }, label));
  }));

  if (Number.isFinite(saved.durationMinutes)) els.duration.value = String(clampDuration(saved.durationMinutes));
}

function readProfile() {
  return {
    ageGroup: els.ageGroup.value,
    conditions: [...els.conditions.querySelectorAll('input:checked')].map((c) => c.value),
  };
}

function readPlan() {
  const hour = els.when.value === '' ? null : Number(els.when.value);
  return { activity: els.activity.value, durationMinutes: clampDuration(els.duration.value), hour };
}

/** Apply a parsed question to the form so the user can see (and correct) what we understood. */
function applyQuestion({ fromExample = false } = {}) {
  const text = els.question.value.trim();
  if (!text) return;
  const intent = parseQuestion(text);
  const understood = [];
  if (intent.activity) {
    els.activity.value = intent.activity;
    understood.push(ACTIVITIES[intent.activity].label.toLowerCase());
  }
  if (intent.durationMinutes) {
    els.duration.value = String(clampDuration(intent.durationMinutes));
    understood.push(`${els.duration.value} min`);
  }
  els.when.value = intent.hour === null ? '' : String(intent.hour);
  if (intent.hour !== null) understood.push(`at ${String(intent.hour).padStart(2, '0')}:00`);
  // Example questions describe a complete scenario, so their conditions replace the
  // current ones; typed questions only add conditions they mention.
  for (const box of els.conditions.querySelectorAll('input')) {
    if (intent.conditions.includes(box.value)) box.checked = true;
    else if (fromExample) box.checked = false;
  }
  for (const c of intent.conditions) understood.push(CONDITIONS[c].toLowerCase());
  els.questionStatus.textContent = understood.length
    ? `Understood: ${understood.join(', ')}. The form has been updated.`
    : "I couldn't pick out an activity or time, so I've used the form values.";
}

// ---------- data flow ----------

function setBusy(busy) {
  els.results.setAttribute('aria-busy', String(busy));
  els.submitBtn.disabled = busy;
  els.searchBtn.disabled = busy;
}

async function searchCity() {
  const query = els.city.value;
  const token = ++searchSeq;
  els.placeResults.hidden = true;
  els.locationStatus.textContent = 'Searching…';
  try {
    const places = await client.searchPlaces(query);
    if (token !== searchSeq) return; // a newer search has started
    state.places = places;
    if (places.length === 0) {
      els.locationStatus.textContent = 'No matching places found. Try another spelling.';
      return;
    }
    fillSelect(els.placeSelect, Object.fromEntries(places.map((p, i) => [String(i), p.label])), '0');
    els.placeResults.hidden = places.length === 1;
    selectPlace(places[0]);
    await refresh();
  } catch (err) {
    if (token === searchSeq) els.locationStatus.textContent = friendly(err);
  }
}

function selectPlace(place) {
  state.place = place;
  state.air = null;
  els.locationStatus.textContent = `Location: ${place.label}`;
  resetHero(`Loading ${place.label.split(',')[0]}…`);
}

function useGeolocation() {
  if (!('geolocation' in navigator)) {
    els.locationStatus.textContent = 'Location is not available in this browser. Please search for a city.';
    return;
  }
  els.locationStatus.textContent = 'Finding your location…';
  navigator.geolocation.getCurrentPosition(
    async ({ coords }) => {
      selectPlace({
        label: `Your location (${coords.latitude.toFixed(2)}, ${coords.longitude.toFixed(2)})`,
        latitude: coords.latitude,
        longitude: coords.longitude,
      });
      await refresh();
    },
    () => { els.locationStatus.textContent = 'Could not get your location. Please search for a city instead.'; },
    { enableHighAccuracy: false, timeout: 10_000, maximumAge: 10 * 60 * 1000 },
  );
}

function resetHero(placeText) {
  $('hero-aqi').textContent = '--';
  $('hero-cat').textContent = '';
  $('hero-place').textContent = placeText;
  $('hero-verdict').hidden = true;
  document.body.dataset.aqi = 'none';
}

/** Fetch (or reuse) data for the current place and render advice. */
async function refresh({ focus = false } = {}) {
  if (!state.place) {
    renderMessage(els.resultsBody, 'Please choose a location first.', 'error');
    els.city.focus();
    return;
  }
  const place = state.place;
  const token = ++refreshSeq;
  setBusy(true);
  try {
    const air = state.air ?? await client.getAirQuality(place.latitude, place.longitude);
    if (token !== refreshSeq || place !== state.place) return; // superseded by a newer request
    state.air = air;
    const result = assess({ current: state.air.current, hourly: state.air.hourly, profile: readProfile(), plan: readPlan() });
    renderAdvice(els.resultsBody, { place: state.place, air: state.air, result });
    renderHeroStat({ place: state.place, result });
    document.body.dataset.aqi = result.category.key;
    haze.setAir(result.aqi, result.category.key);
    save();
    if (focus) els.results.focus();
  } catch (err) {
    if (token !== refreshSeq) return;
    renderMessage(els.resultsBody, friendly(err), 'error');
    resetHero(`Couldn't load ${place.label.split(',')[0]}`);
  } finally {
    if (token === refreshSeq) setBusy(false);
  }
}

function friendly(err) {
  if (err instanceof ApiError) return err.message;
  console.error(err);
  return 'Something went wrong. Please try again.';
}

// ---------- events ----------

function init() {
  const saved = loadSaved();
  buildForm(saved);

  els.searchBtn.addEventListener('click', searchCity);
  els.city.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      searchCity();
    }
  });
  els.placeSelect.addEventListener('change', () => {
    const place = state.places[Number(els.placeSelect.value)];
    if (place) {
      selectPlace(place);
      refresh();
    }
  });
  els.geoBtn.addEventListener('click', useGeolocation);

  els.form.addEventListener('submit', (e) => {
    e.preventDefault();
    refresh({ focus: true });
  });

  els.askForm.addEventListener('submit', (e) => {
    e.preventDefault();
    applyQuestion({ fromExample: els.askForm.dataset.example === '1' });
    delete els.askForm.dataset.example;
    if (state.place) refresh({ focus: true });
    else {
      els.questionStatus.textContent += ' Now choose your city below to get the answer.';
      els.city.focus();
    }
  });

  for (const chip of document.querySelectorAll('.prompt-chip')) {
    chip.addEventListener('click', () => {
      els.question.value = chip.dataset.q ?? '';
      els.askForm.dataset.example = '1';
      els.askForm.requestSubmit();
    });
  }

  // Profile / plan changes re-run the advisor instantly on already-fetched data.
  for (const el of [els.ageGroup, els.activity, els.duration, els.when, els.conditions]) {
    el.addEventListener('change', () => { if (state.place) refresh(); });
  }

  const p = saved.place;
  if (p && typeof p.label === 'string' && Number.isFinite(p.latitude) && Number.isFinite(p.longitude)) {
    selectPlace({ label: p.label, latitude: p.latitude, longitude: p.longitude });
    els.city.value = p.label.split(',')[0];
    refresh();
  }
}

init();
