/**
 * Ambient "air" background: drifting particles whose density and colour follow
 * the current AQI, so the page literally looks hazier when the air is worse.
 * Decorative only (aria-hidden canvas). Respects prefers-reduced-motion and
 * pauses when the tab is hidden to save CPU and battery.
 */

const COLORS = Object.freeze({
  none: [125, 211, 252],
  good: [52, 211, 153],
  moderate: [250, 204, 21],
  usg: [251, 146, 60],
  unhealthy: [248, 113, 113],
  'very-unhealthy': [192, 132, 252],
  hazardous: [244, 63, 94],
});

/** Particle count for an AQI (pure, exported for tests). */
export function particleCount(aqi, area = 1_440_000) {
  const base = Number.isFinite(aqi) ? 40 + Math.min(500, Math.max(0, aqi)) * 0.7 : 50;
  const scale = Math.min(1.5, Math.max(0.35, area / 1_440_000)); // fewer on small screens
  return Math.round(base * scale);
}

export function createHaze(canvas) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return { setAir() {} };
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let width = 0;
  let height = 0;
  let particles = [];
  let color = COLORS.none;
  let aqi = null;
  let frame = 0;

  const spawn = () => ({
    x: Math.random() * width,
    y: Math.random() * height,
    r: 0.6 + Math.random() * 2.4,
    vx: (Math.random() - 0.3) * 0.25,
    vy: (Math.random() - 0.5) * 0.12,
    a: 0.12 + Math.random() * 0.45,
  });

  function resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    reseed();
  }

  function reseed() {
    const target = particleCount(aqi, width * height);
    while (particles.length < target) particles.push(spawn());
    particles.length = target;
    if (reduceMotion) draw();
  }

  function draw() {
    ctx.clearRect(0, 0, width, height);
    const [r, g, b] = color;
    for (const p of particles) {
      ctx.beginPath();
      ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${p.a})`;
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function tick() {
    for (const p of particles) {
      p.x += p.vx;
      p.y += p.vy;
      if (p.x > width + 4) p.x = -4;
      if (p.x < -4) p.x = width + 4;
      if (p.y > height + 4) p.y = -4;
      if (p.y < -4) p.y = height + 4;
    }
    draw();
    frame = requestAnimationFrame(tick);
  }

  function start() {
    if (reduceMotion || frame) return;
    frame = requestAnimationFrame(tick);
  }

  function stop() {
    cancelAnimationFrame(frame);
    frame = 0;
  }

  window.addEventListener('resize', resize, { passive: true });
  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));
  resize();
  start();

  return {
    /** Update the haze for a new AQI and category key. */
    setAir(nextAqi, categoryKey) {
      aqi = nextAqi;
      color = COLORS[categoryKey] ?? COLORS.none;
      reseed();
    },
  };
}
