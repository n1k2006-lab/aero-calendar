/**
 * seasons.js — автоопределение сезона, ручной переключатель
 * и лёгкие фоновые частицы (снег зимой, мягкие блики в остальных сезонах).
 */

import { getState, setSeasonMode, subscribe } from './state.js';

export const SEASON_ORDER = ['winter', 'spring', 'summer', 'autumn'];
export const WEATHER_EFFECTS = ['clear', 'cloudy', 'rain', 'snow', 'storm'];

export const SEASON_TITLES = {
  auto: 'Авто',
  winter: 'Зима',
  spring: 'Весна',
  summer: 'Лето',
  autumn: 'Осень',
};

const MONTH_SEASONS = [
  'winter', 'winter', 'spring', 'spring', 'spring',
  'summer', 'summer', 'summer', 'autumn', 'autumn', 'autumn', 'winter',
];

const THEME_COLORS = {
  winter: '#0e2a41',
  spring: '#14503a',
  summer: '#0f4b6e',
  autumn: '#4a2412',
};

const SWITCH_OPTIONS = ['auto', ...SEASON_ORDER];
let currentSeason = 'winter';
let currentWeatherEffect = 'clear';

/** Сезон по текущему месяцу (декабрь–февраль — зима и т. д.). */
export function detectSeason(date = new Date()) {
  return MONTH_SEASONS[date.getMonth()];
}

/** Сезон с учётом ручного режима из настроек. */
export function getEffectiveSeason() {
  const { seasonMode } = getState();
  return SEASON_ORDER.includes(seasonMode) ? seasonMode : detectSeason();
}

/* ===== Переключатель сезонов ===== */

function renderSwitcher() {
  const container = document.querySelector('#season-switch');
  if (!container) return;

  container.innerHTML = SWITCH_OPTIONS.map((mode) => (
    `<button type="button" class="season-switch__btn" data-season="${mode}" aria-pressed="false">${SEASON_TITLES[mode]}</button>`
  )).join('');

  container.addEventListener('click', (event) => {
    const button = event.target.closest('.season-switch__btn');
    if (!button) return;
    setSeasonMode(button.dataset.season);
  });
}

function updateSwitcher() {
  const { seasonMode } = getState();
  document.querySelectorAll('.season-switch__btn').forEach((button) => {
    const active = button.dataset.season === seasonMode;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  });
}

/* ===== Применение сезона ===== */

export function applySeason() {
  const season = getEffectiveSeason();
  currentSeason = season;

  SEASON_ORDER.forEach((id) => {
    document.body.classList.toggle(`season-${id}`, id === season);
  });
  document.body.dataset.season = season;

  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEME_COLORS[season] ?? THEME_COLORS.winter);

  setParticleSeason(season);
  updateSwitcher();

  document.dispatchEvent(new CustomEvent('aero:season-change', { detail: { season } }));
  return season;
}

/* ===== Инициализация ===== */

export function initSeasons() {
  renderSwitcher();
  setupSeasonCanvas();
  applySeason();
  startSeasonParticles();

  subscribe(() => {
    const season = getEffectiveSeason();
    updateSwitcher();
    if (season !== currentSeason) applySeason();
  });
}

/* ===== Погодные эффекты (дождь, снег, гроза) ===== */

/**
 * Переключает погодный слой на canvas независимо от выбранного сезона.
 * @param {'clear'|'cloudy'|'rain'|'snow'|'storm'} type
 */
export function setWeatherEffect(type) {
  const effect = WEATHER_EFFECTS.includes(type) ? type : 'clear';
  currentWeatherEffect = effect;

  if (document.body) document.body.dataset.weather = effect;
  particleCanvas.weatherEffect = effect;

  if (particleCanvas.el) {
    rebuildWeatherParticles();
    if (particleCanvas.reduced) {
      drawSeasonFrame();
    } else if (!document.hidden) {
      startSeasonParticles();
    }
  }

  document.dispatchEvent(new CustomEvent('aero:weather-effect', { detail: { effect } }));
  return effect;
}

export function getWeatherEffect() {
  return currentWeatherEffect;
}

/* ===== Canvas-частицы ===== */

const PARTICLE_PALETTES = {
  winter: {
    colors: ['rgba(255, 255, 255, ', 'rgba(214, 240, 255, '],
    glow: 'rgba(170, 225, 255, 0.4)',
    radius: [1.1, 3.2],
    speed: [16, 44],
    sway: [8, 24],
    glowBlur: 5,
  },
  spring: {
    colors: ['rgba(255, 226, 242, ', 'rgba(206, 255, 224, ', 'rgba(255, 255, 255, '],
    glow: 'rgba(200, 255, 220, 0.35)',
    radius: [1.4, 3.4],
    speed: [10, 26],
    sway: [10, 30],
    glowBlur: 4,
  },
  summer: {
    colors: ['rgba(255, 232, 170, ', 'rgba(255, 255, 255, ', 'rgba(158, 244, 255, '],
    glow: 'rgba(255, 224, 150, 0.45)',
    radius: [1.2, 3],
    speed: [6, 18],
    sway: [12, 34],
    glowBlur: 8,
  },
  autumn: {
    colors: ['rgba(255, 196, 128, ', 'rgba(255, 150, 100, ', 'rgba(255, 226, 170, '],
    glow: 'rgba(255, 170, 110, 0.35)',
    radius: [1.6, 4.2],
    speed: [18, 46],
    sway: [14, 36],
    glowBlur: 3,
  },
};

const particleCanvas = {
  el: null,
  ctx: null,
  particles: [],
  season: 'winter',
  width: 0,
  height: 0,
  raf: 0,
  running: false,
  reduced: false,
  lastTime: 0,
  weatherEffect: 'clear',
  rainDrops: [],
  snowFlakes: [],
  flashAlpha: 0,
  nextFlash: 0,
};

let resizeTimerId = 0;

function randomBetween(min, max) {
  return min + Math.random() * (max - min);
}

function getPalette(season) {
  return PARTICLE_PALETTES[season] ?? PARTICLE_PALETTES.winter;
}

function createSeasonParticle(season, { scattered = true } = {}) {
  const palette = getPalette(season);
  return {
    x: Math.random() * particleCanvas.width,
    y: scattered ? Math.random() * particleCanvas.height : -randomBetween(10, 90),
    radius: randomBetween(palette.radius[0], palette.radius[1]),
    speed: randomBetween(palette.speed[0], palette.speed[1]),
    swayAmplitude: randomBetween(palette.sway[0], palette.sway[1]),
    swaySpeed: randomBetween(0.4, 1.1),
    phase: Math.random() * Math.PI * 2,
    alpha: randomBetween(0.3, 0.85),
    color: palette.colors[Math.floor(Math.random() * palette.colors.length)],
    glow: palette.glow,
    glowBlur: palette.glowBlur,
  };
}

function rebuildSeasonParticles() {
  const count = Math.round(Math.min(52, Math.max(16, particleCanvas.width / 30)));
  particleCanvas.particles = Array.from(
    { length: count },
    () => createSeasonParticle(particleCanvas.season),
  );
}

function rebuildWeatherParticles() {
  const { width, height, weatherEffect } = particleCanvas;
  particleCanvas.rainDrops = [];
  particleCanvas.snowFlakes = [];
  particleCanvas.flashAlpha = 0;
  particleCanvas.nextFlash = 0;

  if (!width || !height) return;

  if (weatherEffect === 'rain' || weatherEffect === 'storm') {
    const count = Math.round(Math.min(150, Math.max(40, width / 10)));
    for (let index = 0; index < count; index += 1) {
      particleCanvas.rainDrops.push({
        x: Math.random() * (width + 160) - 40,
        y: Math.random() * height,
        length: randomBetween(9, 24),
        speed: randomBetween(520, 880),
      });
    }
  }

  if (weatherEffect === 'snow') {
    const count = Math.round(Math.min(80, Math.max(26, width / 18)));
    for (let index = 0; index < count; index += 1) {
      particleCanvas.snowFlakes.push({
        x: Math.random() * width,
        y: Math.random() * height,
        radius: randomBetween(1.4, 3.2),
        speed: randomBetween(22, 58),
        sway: randomBetween(8, 26),
        phase: Math.random() * Math.PI * 2,
        alpha: randomBetween(0.35, 0.85),
      });
    }
  }

  if (weatherEffect === 'storm') {
    particleCanvas.nextFlash = randomBetween(1.2, 4);
  }
}

function updateWeatherParticles(delta) {
  const { width, height, weatherEffect } = particleCanvas;

  particleCanvas.rainDrops.forEach((drop) => {
    drop.y += drop.speed * delta;
    drop.x -= drop.speed * 0.16 * delta;
    if (drop.y > height + 30 || drop.x < -50) {
      drop.x = Math.random() * (width + 160);
      drop.y = -randomBetween(10, height * 0.5);
    }
  });

  particleCanvas.snowFlakes.forEach((flake) => {
    flake.phase += delta * 0.8;
    flake.y += flake.speed * delta;
    flake.x += Math.sin(flake.phase) * flake.sway * delta;
    if (flake.y > height + 20) {
      flake.y = -randomBetween(8, 70);
      flake.x = Math.random() * width;
    }
    if (flake.x < -20) flake.x = width + 10;
    if (flake.x > width + 20) flake.x = -10;
  });

  if (weatherEffect === 'storm') {
    particleCanvas.nextFlash -= delta;
    if (particleCanvas.nextFlash <= 0) {
      particleCanvas.flashAlpha = randomBetween(0.07, 0.16);
      particleCanvas.nextFlash = randomBetween(2.4, 6.5);
    }
    particleCanvas.flashAlpha = Math.max(0, particleCanvas.flashAlpha - delta * 0.5);
  }
}

function drawWeatherParticles() {
  const { ctx, width, height } = particleCanvas;
  if (!ctx) return;

  if (particleCanvas.rainDrops.length) {
    ctx.save();
    ctx.strokeStyle = 'rgba(205, 232, 255, 0.42)';
    ctx.lineWidth = 1.1;
    ctx.lineCap = 'round';
    ctx.beginPath();
    particleCanvas.rainDrops.forEach((drop) => {
      ctx.moveTo(drop.x, drop.y);
      ctx.lineTo(drop.x - drop.length * 0.18, drop.y + drop.length);
    });
    ctx.stroke();
    ctx.restore();
  }

  if (particleCanvas.snowFlakes.length) {
    ctx.save();
    ctx.shadowBlur = 6;
    ctx.shadowColor = 'rgba(210, 240, 255, 0.45)';
    particleCanvas.snowFlakes.forEach((flake) => {
      ctx.fillStyle = `rgba(255, 255, 255, ${flake.alpha})`;
      ctx.beginPath();
      ctx.arc(flake.x, flake.y, flake.radius, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.restore();
  }

  if (particleCanvas.flashAlpha > 0.002) {
    ctx.save();
    ctx.fillStyle = `rgba(222, 236, 255, ${particleCanvas.flashAlpha})`;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }
}

/** Смена сезона: перекрашиваем частицы, не перезапуская анимацию. */
export function setParticleSeason(season) {
  if (!SEASON_ORDER.includes(season) || season === particleCanvas.season) return;
  particleCanvas.season = season;
  if (!particleCanvas.el) return;

  particleCanvas.particles = particleCanvas.particles.map(() => (
    createSeasonParticle(season)
  ));

  if (particleCanvas.reduced) drawSeasonFrame();
}

function drawSeasonFrame() {
  const { ctx, width, height } = particleCanvas;
  if (!ctx) return;

  ctx.clearRect(0, 0, width, height);

  particleCanvas.particles.forEach((particle) => {
    ctx.fillStyle = `${particle.color}${particle.alpha})`;
    ctx.shadowBlur = particle.glowBlur;
    ctx.shadowColor = particle.glow;
    ctx.beginPath();
    ctx.arc(particle.x, particle.y, particle.radius, 0, Math.PI * 2);
    ctx.fill();
  });

  ctx.shadowBlur = 0;
  drawWeatherParticles();
}

function animateSeasonParticles(timestamp) {
  if (!particleCanvas.ctx) return;

  const delta = particleCanvas.lastTime
    ? Math.min(0.05, (timestamp - particleCanvas.lastTime) / 1000)
    : 0.016;
  particleCanvas.lastTime = timestamp;

  const { width, height } = particleCanvas;

  particleCanvas.particles.forEach((particle) => {
    particle.phase += particle.swaySpeed * delta;
    particle.y += particle.speed * delta;
    particle.x += Math.sin(particle.phase) * particle.swayAmplitude * delta;

    if (particle.y - particle.radius > height + 30) {
      Object.assign(particle, createSeasonParticle(particleCanvas.season, { scattered: false }));
    }
    if (particle.x < -40) particle.x = width + 30;
    if (particle.x > width + 40) particle.x = -30;
  });

  updateWeatherParticles(delta);
  drawSeasonFrame();
  particleCanvas.raf = window.requestAnimationFrame(animateSeasonParticles);
}

export function startSeasonParticles() {
  if (!particleCanvas.ctx || particleCanvas.running || particleCanvas.reduced) return;
  particleCanvas.running = true;
  particleCanvas.lastTime = 0;
  particleCanvas.raf = window.requestAnimationFrame(animateSeasonParticles);
}

export function stopSeasonParticles() {
  particleCanvas.running = false;
  window.cancelAnimationFrame(particleCanvas.raf);
}

function resizeSeasonCanvas() {
  const { el, ctx } = particleCanvas;
  if (!el || !ctx) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  particleCanvas.width = window.innerWidth;
  particleCanvas.height = window.innerHeight;

  el.width = Math.max(1, Math.round(particleCanvas.width * dpr));
  el.height = Math.max(1, Math.round(particleCanvas.height * dpr));
  el.style.width = `${particleCanvas.width}px`;
  el.style.height = `${particleCanvas.height}px`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  rebuildSeasonParticles();
  rebuildWeatherParticles();
  drawSeasonFrame();
}

function setupSeasonCanvas() {
  particleCanvas.el = document.querySelector('#season-canvas');
  if (!particleCanvas.el) return;

  particleCanvas.ctx = particleCanvas.el.getContext('2d');
  if (!particleCanvas.ctx) return;

  particleCanvas.weatherEffect = currentWeatherEffect;

  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  particleCanvas.reduced = motionQuery.matches;

  resizeSeasonCanvas();

  window.addEventListener('resize', () => {
    window.clearTimeout(resizeTimerId);
    resizeTimerId = window.setTimeout(resizeSeasonCanvas, 160);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopSeasonParticles();
    else startSeasonParticles();
  });

  const onMotionChange = (event) => {
    particleCanvas.reduced = event.matches;
    if (particleCanvas.reduced) {
      stopSeasonParticles();
      drawSeasonFrame();
    } else {
      startSeasonParticles();
    }
  };

  if (typeof motionQuery.addEventListener === 'function') {
    motionQuery.addEventListener('change', onMotionChange);
  } else if (typeof motionQuery.addListener === 'function') {
    motionQuery.addListener(onMotionChange);
  }
}
