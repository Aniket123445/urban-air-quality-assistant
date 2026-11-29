# Urban Air Quality Assistant

A context-aware assistant that turns **live urban air-quality data** into **personal, actionable advice**: *should I go out, when, and how?*

**Live demo (Vercel):** https://urban-air-quality-assistant-azure.vercel.app

Mirror on GitHub Pages: https://aniket123445.github.io/urban-air-quality-assistant/

Ask it something like *"Can I go for a 45 minute run at 6pm? I have asthma."* It reads the forecast for your city, weighs who you are and what you plan to do, and answers with a clear verdict, the cleanest time window today, and prioritised precautions.

---

## Chosen vertical

**Challenge 6: Urban Air Quality Assistant.**

**Persona:** a city resident deciding how to live with day-to-day air pollution. It might be a runner in Delhi, a parent deciding whether kids can play outside, a commuter choosing a route, or someone with asthma or a heart condition who needs extra caution. A raw AQI number doesn't tell any of them what to *do*. This assistant does.

## Approach and logic

The core is a **pure, deterministic decision engine** ([`src/advisor.js`](src/advisor.js)) that combines four kinds of context:

| Context | Source | Why it matters |
|---|---|---|
| **Air quality now and next 24 h** | Open-Meteo (CAMS models), US EPA AQI | The hazard itself, and how it changes over the day |
| **Who you are** | Age group plus conditions (respiratory, cardiac, pregnancy) | EPA "sensitive groups" react at lower AQI levels |
| **What you'll do** | Activity type, so exertion and outdoor/indoor | Breathing rate multiplies the dose you inhale |
| **How long and when** | Duration and a target hour | Longer exposure means a higher dose; the forecast hour may differ from now |

### Decision rules

1. **AQI category**: the EPA scale (Good 0–50 … Hazardous 301+) gives a base level from 0 to 5.
2. **Personal risk**: sensitive groups (children, adults 65+, anyone with a listed condition) move up one level once air is above *Good*, matching EPA guidance that they should act earlier.
3. **Plan score** = personal risk + exertion weight (high 0, moderate −1, low −2) + 1 if the duration is over 60 min.
4. **Verdict**: score ≤1 → **Go ahead**, 2 → **Go, with precautions**, 3 → **Reschedule or move indoors**, ≥4 → **Avoid outdoor activity**. Indoor activities are always fine and get indoor-air tips instead.
5. **Best time window**: a sliding window over the next 24 hourly forecasts finds the daytime slot (05:00–22:00) with the lowest average AQI for your duration. It is suggested only when it actually leads to a *safer* verdict.
6. **Trend**: the next 6 hours vs now (±15 AQI) shows *improving*, *worsening* or *stable*. If the verdict is *Go* but air is worsening, the assistant says "go sooner".
7. **Pollutant-aware precautions**: the dominant pollutant changes the advice.
   - **PM2.5 / PM10**: an N95/FFP2 mask helps.
   - **Ozone**: masks don't help, and mornings are cleaner (ozone peaks in the afternoon).
   - **NO₂ / CO**: traffic pollutants, so pick routes through parks and away from busy roads.
8. **Condition-specific advice**: inhaler and action plan for respiratory conditions, warning symptoms for cardiac conditions, limited exposure in pregnancy, calmer play for kids, and car recirculation for commuters.

Recommendations are de-duplicated and **sorted by priority**, so the most important action is always first.

### Natural-language questions

[`src/intent.js`](src/intent.js) is a small, **offline rule-based parser**. It pulls out the activity ("jog", "cricket", "kids"), the time ("6pm", "18:30", "evening", "now"), the duration ("45 minutes", "an hour", "1.5 hours") and conditions ("asthma", "pregnant"). It then **fills in the form visibly**, so you can see and correct what it understood. Nothing you type leaves the browser.

## How the solution works

```
 ┌──────────────┐   city / GPS   ┌────────────────────┐
 │  index.html  │ ─────────────▶ │  api.js            │──▶ Open-Meteo geocoding
 │  form + Q&A  │                │  validate · fetch  │──▶ Open-Meteo air quality
 └──────┬───────┘                │  cache (10 min)    │
        │ question               └─────────┬──────────┘
        ▼                                  │ normalised { current, hourly }
 ┌──────────────┐  profile + plan ┌────────▼───────────┐     ┌──────────┐
 │  intent.js   │ ──────────────▶ │  advisor.js        │ ──▶ │  ui.js   │ ──▶ advice cards,
 │  NL parser   │                 │  decision engine   │     │ (DOM)    │     24 h chart
 └──────────────┘                 └────────────────────┘     └──────────┘
                                   uses aqi.js (EPA maths)
```

1. Pick a city (geocoding search) or use your current location.
2. The app fetches **current pollutant sub-indices and a 48 h hourly AQI forecast** in one request.
3. Fill in the profile and plan, or just type a question.
4. `assess()` returns the verdict, personal risk, best window, trend, dominant pollutant and recommendations.
5. Results render as accessible cards plus a 24-hour colour-coded chart, which also has a screen-reader table.
6. The whole page reacts to the air: ambient lighting and a drifting particle "haze" get denser and change colour with the AQI category (green when clean, purple or red when polluted). It is decorative only, pauses in background tabs and stays static with reduced motion.
7. Changing any profile or plan field **re-runs the advice instantly** on the cached data, with no new network call.

### Project structure

```
index.html            App shell (semantic HTML, strict CSP)
css/styles.css        Responsive, light/dark, high-contrast styles
src/aqi.js            EPA AQI breakpoints, categories, dominant pollutant
src/advisor.js        Decision engine (pure functions)
src/intent.js         Natural-language question parser
src/api.js            Open-Meteo client: validation, timeout, caching, normalisation
src/ui.js             DOM rendering: hero AQI orb, gauge, cards, chart (textContent only)
src/haze.js           Ambient particle "haze" whose density and colour follow the live AQI
src/main.js           Controller wiring it together
scripts/serve.js      Zero-dependency local dev server
tests/*.test.js       59 unit tests (node:test)
```

### Run locally

No install step and **zero dependencies**. You only need Node.js 20 or later.

```bash
npm start        # http://localhost:8080
npm test         # run the unit tests
npm run test:coverage
```

## Evaluation focus areas

- **Code quality**: small single-purpose ES modules, pure logic separated from I/O and DOM, JSDoc on public functions, frozen constant tables, no globals.
- **Security**:
  - **No API keys or secrets**, because Open-Meteo is key-less.
  - A strict **Content-Security-Policy**: only self-hosted scripts, styles limited to self plus Google Fonts, network access only to the two Open-Meteo hosts, `object-src 'none'`, `base-uri 'none'`.
  - All dynamic text is rendered with `textContent` (never `innerHTML`), so there is no XSS surface.
  - User input is sanitised, length-capped and URL-encoded with `URLSearchParams`, and coordinates are range-checked.
  - Requests use `credentials: 'omit'`, `no-referrer` and a 10 s timeout.
  - Health data stays in the browser, in `localStorage` only.
  - On Vercel, `vercel.json` also sends HTTP security headers: CSP with `frame-ancestors 'none'`, HSTS, `X-Frame-Options: DENY`, `nosniff`, `no-referrer` and a restrictive `Permissions-Policy`. `.vercelignore` keeps tests and scripts out of the deployment.
  - The dev server binds to localhost and blocks path traversal.
- **Efficiency**:
  - One request fetches current values plus the forecast, asking only for the fields that are used.
  - A 10-minute in-memory cache with bounded size.
  - Profile and plan changes re-compute locally with no refetch.
  - No framework and no dependencies; the whole app is about 50 KB unminified.
- **Testing**: 59 unit tests covering AQI breakpoints and boundaries, every verdict rule, best-window, trend and forecast logic, NL parsing edge cases, and the API client (validation, caching, error wrapping, with mocked `fetch`). Line coverage is about 98%. GitHub Actions runs the tests on Node 20 and 22.
- **Accessibility**:
  - Dark theme with WCAG-AA text contrast; decorative layers are `aria-hidden`.
  - Semantic landmarks, a skip link, `fieldset`/`legend` groups and labelled controls.
  - `aria-live` status and results regions, and focus moves to the results after submit.
  - The category is always shown as **text, not colour alone**.
  - The chart has a screen-reader data table.
  - 44 px touch targets, visible focus rings, dark-mode and reduced-motion support, and a responsive layout down to 320 px.
- **Problem alignment**: every output answers a real decision for a city dweller: *go / adjust / reschedule / avoid*, *when*, and *how to protect yourself*.

## Assumptions

- **US EPA AQI scale** is used everywhere for one consistent, well-documented scale. The provider's AQI uses EPA's averaging conventions (for example 24 h means for particulates). Where the provider omits a value, PM2.5/PM10 AQI is computed locally with the **May 2024 EPA breakpoints**.
- **Data is modelled, not from ground sensors.** Open-Meteo serves CAMS forecasts at roughly 11–40 km resolution. That is good for city-level planning but doesn't capture street-level hotspots.
- Times are the **location's local time** (`timezone=auto`). A question like "at 7" with no am/pm is read as daytime: 1–6 means pm and 7–11 means am.
- Outdoor windows are only suggested between **05:00 and 22:00**.
- Sensitivity is modelled as a single one-step increase. Real sensitivity varies by person, so the app is **guidance, not medical advice**.
- Health details are optional, never leave the device, and are stored only for convenience.

## License

[MIT](LICENSE)
