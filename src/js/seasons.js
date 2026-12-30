/**
 * seasons.js — автоопределение сезона, ручной переключатель
 * и лёгкие фоновые частицы (снег зимой, мягкие блики в остальных сезонах).
 */

import { BG_STYLES, getState, setSeasonMode, subscribe } from './state.js';
import { triggerHaptic } from './haptics.js';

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

/**
 * +25% к альфе снежинок погодного слоя: при прозрачности стекла 80–100%
 * снег идёт прямо за сеткой календаря и должен быть отчётливо виден.
 */
export const SNOW_ALPHA_BOOST = 1.25;

/** Сезон по текущему месяцу (декабрь–февраль — зима и т. д.). */
export function detectSeason(date = new Date()) {
  return MONTH_SEASONS[date.getMonth()];
}

/** Сезон с учётом ручного режима из настроек. */
export function getEffectiveSeason() {
  const { seasonMode } = getState();
  return SEASON_ORDER.includes(seasonMode) ? seasonMode : detectSeason();
}

/* ===== Реальное время суток поверх сезонов (Часть 2) ===== */

export const DAY_PHASES = ['dawn', 'day', 'dusk', 'night'];

/** Значение data-day-phase, когда атмосфера времени суток выключена. */
export const DAY_PHASE_OFF = 'off';

/** Подписи фаз для строки статуса и чипсов в Настройках. */
export const DAY_PHASE_TITLES = {
  auto: 'Авто',
  dawn: 'Рассвет',
  day: 'День',
  dusk: 'Закат',
  night: 'Ночь',
  off: 'Выключено',
};

/** Ключ кэша погоды: читаем sunrise/sunset напрямую, без цикла weather.js → seasons.js. */
const WEATHER_CACHE_KEY = 'aero_weather_cache_v1';

/** Окна фаз вокруг рассвета и заката (минуты от полуночи). */
const DAWN_LEAD_MINUTES = 40;
const DAWN_TAIL_MINUTES = 55;
const DUSK_LEAD_MINUTES = 55;
const DUSK_TAIL_MINUTES = 45;

/** Фолбэк без данных Open-Meteo: 05:30–08:00 / 08:00–18:30 / 18:30–20:30. */
const FALLBACK_WINDOWS = {
  dawn: [5 * 60 + 30, 8 * 60],
  day: [8 * 60, 18 * 60 + 30],
  dusk: [18 * 60 + 30, 20 * 60 + 30],
};

/** Мягкий таймер: фаза пересчитывается раз в 5 минут, без тяжёлых таймеров на кадр. */
const DAY_PHASE_INTERVAL = 5 * 60 * 1000;

let dayPhaseTimer = 0;
let currentDayPhase = '';
let lastDayPhaseEnabled = null;
let lastDayPhaseOverride = null;

/** «2026-12-30T07:14» или «07:14» → минуты от полуночи; NaN, если не разобрать. */
function parseSunMinutes(value) {
  if (typeof value !== 'string' || !value.trim()) return NaN;
  const match = value.trim().match(/T?(\d{2}):(\d{2})/);
  if (!match) return NaN;

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return NaN;
  if (hours > 23 || minutes > 59) return NaN;

  return hours * 60 + minutes;
}

function minutesOfDay(now) {
  const date = now instanceof Date ? now : new Date(now);
  const valid = !Number.isNaN(date.getTime()) ? date : new Date();
  return valid.getHours() * 60 + valid.getMinutes();
}

/**
 * Чистая функция фазы суток: `dawn` | `day` | `dusk` | `night`.
 *
 * С данными Open-Meteo (sunrise/sunset — ISO-строки):
 *   dawn  от sunrise − 40 мин до sunrise + 55 мин;
 *   day   от sunrise + 55 мин до sunset − 55 мин;
 *   dusk  от sunset − 55 мин до sunset + 45 мин;
 *   night всё остальное время.
 *
 * Без кэша погоды — мягкий фолбэк по часам (см. FALLBACK_WINDOWS).
 */
export function computeDayPhase(now = new Date(), sunriseIso = null, sunsetIso = null) {
  const minutes = minutesOfDay(now);
  const sunrise = parseSunMinutes(sunriseIso);
  const sunset = parseSunMinutes(sunsetIso);

  if (Number.isFinite(sunrise) && Number.isFinite(sunset) && sunset > sunrise) {
    if (minutes >= sunrise - DAWN_LEAD_MINUTES && minutes < sunrise + DAWN_TAIL_MINUTES) return 'dawn';
    if (minutes >= sunrise + DAWN_TAIL_MINUTES && minutes < sunset - DUSK_LEAD_MINUTES) return 'day';
    if (minutes >= sunset - DUSK_LEAD_MINUTES && minutes < sunset + DUSK_TAIL_MINUTES) return 'dusk';
    return 'night';
  }

  if (minutes >= FALLBACK_WINDOWS.dawn[0] && minutes < FALLBACK_WINDOWS.dawn[1]) return 'dawn';
  if (minutes >= FALLBACK_WINDOWS.day[0] && minutes < FALLBACK_WINDOWS.day[1]) return 'day';
  if (minutes >= FALLBACK_WINDOWS.dusk[0] && minutes < FALLBACK_WINDOWS.dusk[1]) return 'dusk';
  return 'night';
}

/** sunrise/sunset/isDay из кэша погоды; null, если кэша ещё нет или он битый. */
export function readSunTimes() {
  try {
    const raw = localStorage.getItem(WEATHER_CACHE_KEY);
    if (!raw) return null;

    const data = JSON.parse(raw)?.data;
    if (!data || typeof data !== 'object') return null;

    return {
      sunrise: typeof data.sunrise === 'string' ? data.sunrise : '',
      sunset: typeof data.sunset === 'string' ? data.sunset : '',
      isDay: data.isDay === true || data.current?.isDay === true,
    };
  } catch (error) {
    return null;
  }
}

function isDayPhaseEnabled() {
  try {
    return getState().dayPhaseEnabled !== false;
  } catch (error) {
    return true;
  }
}

/**
 * Ручной предпросмотр фазы из Настроек: 'auto' — по реальному времени,
 * иначе `dawn` | `day` | `dusk` | `night` включается принудительно.
 */
export function getDayPhaseOverride() {
  try {
    const value = getState().dayPhaseOverride;
    return DAY_PHASES.includes(value) ? value : 'auto';
  } catch (error) {
    return 'auto';
  }
}

/** Сообщаем UI (строка статуса в Настройках) о применённой фазе. */
function notifyDayPhase(phase, override = getDayPhaseOverride()) {
  if (typeof document === 'undefined' || typeof CustomEvent !== 'function') return;
  try {
    document.dispatchEvent(new CustomEvent('aero:day-phase', { detail: { phase, override } }));
  } catch (error) {
    // без DOM-событий атмосфера продолжает работать
  }
}

/** Текущая применённая фаза (для отладки и тестов). */
export function getDayPhase() {
  return currentDayPhase;
}

/**
 * Пересчитывает фазу и пишет `data-day-phase` в <html>. Слой атмосферы живёт
 * в seasons.css и не ломает ни сезонные градиенты, ни canvas-осадки.
 *
 * Выключенный тумблер «Атмосфера времени суток» даёт явный `data-day-phase="off"`
 * (а не отсутствие атрибута): seasons.css по нему гарантированно обнуляет
 * оверлей и полностью скрывает звёзды. Если включён ручной предпросмотр
 * (dayPhaseOverride ≠ auto), фаза ставится принудительно — её сразу видно
 * на экране, даже не дожидаясь нужного времени суток.
 */
export function applyDayPhase(now = new Date()) {
  if (typeof document === 'undefined' || !document.documentElement) return currentDayPhase;

  const root = document.documentElement;

  if (!isDayPhaseEnabled()) {
    if (root.dataset.dayPhase !== DAY_PHASE_OFF) root.dataset.dayPhase = DAY_PHASE_OFF;
    currentDayPhase = DAY_PHASE_OFF;
    notifyDayPhase(DAY_PHASE_OFF);
    return DAY_PHASE_OFF;
  }

  const override = getDayPhaseOverride();
  let phase;

  if (override === 'auto') {
    const sun = readSunTimes();
    phase = computeDayPhase(now, sun?.sunrise, sun?.sunset);
  } else {
    phase = override;
  }

  currentDayPhase = phase;
  if (root.dataset.dayPhase !== phase) root.dataset.dayPhase = phase;
  notifyDayPhase(phase, override);

  return phase;
}

/**
 * Запуск атмосферы: сразу при старте, при обновлении погоды (aero:weather-updated),
 * при возврате из фона, по мягкому таймеру раз в 5 минут и — главное —
 * мгновенно при переключении тумблера или чипсов фазы в Настройках.
 */
export function initDayPhase() {
  if (typeof document === 'undefined' || typeof window === 'undefined') return () => {};

  lastDayPhaseEnabled = isDayPhaseEnabled();
  lastDayPhaseOverride = getDayPhaseOverride();
  applyDayPhase();

  const refresh = () => applyDayPhase();

  window.addEventListener('aero:weather-updated', refresh);
  if (typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refresh();
    });
  }

  window.clearInterval(dayPhaseTimer);
  dayPhaseTimer = window.setInterval(refresh, DAY_PHASE_INTERVAL);

  // Настройки «Атмосфера времени суток» и предпросмотр фазы: реагируем на
  // subscribe() сразу, не дожидаясь пятиминутного таймера и перезагрузки.
  subscribe(() => {
    const enabled = isDayPhaseEnabled();
    const override = getDayPhaseOverride();
    if (enabled === lastDayPhaseEnabled && override === lastDayPhaseOverride) return;

    lastDayPhaseEnabled = enabled;
    lastDayPhaseOverride = override;
    applyDayPhase();
  });

  return refresh;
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
    triggerHaptic('light');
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

/* ===== Фотореалистичные сезонные пейзажи (плавный кроссфейд) =====
 *
 * Слои живут в index.html внутри .seasons-backdrop:
 *   <div class="seasons-photos">
 *     <div class="seasons-photo" data-season-photo="winter"></div> …
 *
 * Картинка грузится из ./bg/${season}.webp с автоматическим фолбэком на
 * ./bg/${season}.jpg (new Image() — только в браузере, в Node безопасно).
 * Как только файл успешно загрузился, элементу ставится background-image и
 * класс .is-loaded — seasons.css проявляет его по opacity (0.75s). Если файлов
 * в public/bg/ пока нет (404), элемент остаётся с opacity: 0 и пользователь
 * без единой ошибки видит прежние сезонные градиенты.
 */

/** Порядок источников: сначала современный webp, затем универсальный jpg. */
const PHOTO_EXTENSIONS = ['webp', 'jpg'];
/** Папка с пейзажами в public/ (Vite копирует её в корень сборки). */
const PHOTO_FOLDER = './bg';

/** Значения html[data-bg-style]. */
export const BG_STYLE_PHOTO = 'photo';
export const BG_STYLE_GRADIENT = 'gradient';

/** Уже загруженные сезоны: повторно сеть не дёргаем. */
const loadedPhotos = new Set();

/** Сохранённый тип фона: photo (по умолчанию) или gradient. */
export function getBgStyle() {
  try {
    const value = getState().bgStyle;
    return value === BG_STYLE_GRADIENT ? BG_STYLE_GRADIENT : BG_STYLE_PHOTO;
  } catch (error) {
    return BG_STYLE_PHOTO;
  }
}

/**
 * Пишет html[data-bg-style] — единственный переключатель слоя пейзажей.
 * Вызывается при старте и мгновенно при переключении в Настройках:
 * seasons.css гасит/проявляет .seasons-photos через opacity.
 * Без DOM (Node-тесты) просто возвращает применённое значение.
 */
export function applyBgStyle(style = getBgStyle()) {
  const next = BG_STYLES.includes(style) ? style : BG_STYLE_PHOTO;
  if (typeof document === 'undefined' || !document.documentElement) return next;

  const root = document.documentElement;
  if (root.dataset.bgStyle !== next) root.dataset.bgStyle = next;
  return next;
}

function getPhotoElement(season) {
  if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return null;
  return document.querySelector(`.seasons-photo[data-season-photo="${season}"]`);
}

/**
 * Пробует расширения по очереди: webp → jpg → сдаёмся (элемент остаётся
 * прозрачным, фоном работают сезонные градиенты). Никаких throw и console.error:
 * отсутствие картинок — штатный сценарий, а не ошибка приложения.
 */
function loadPhotoSource(season, index = 0) {
  if (index >= PHOTO_EXTENSIONS.length) return;

  const element = getPhotoElement(season);
  if (!element) return;

  const url = `${PHOTO_FOLDER}/${season}.${PHOTO_EXTENSIONS[index]}`;
  const image = new Image();

  image.onload = () => {
    element.style.backgroundImage = `url('${url}')`;
    element.classList.add('is-loaded');
    loadedPhotos.add(season);
  };
  image.onerror = () => {
    loadPhotoSource(season, index + 1);
  };

  image.src = url;
}

/** Предзагрузка всех четырёх пейзажей; в Node (без document/Image) — no-op. */
export function loadSeasonPhotos() {
  if (typeof document === 'undefined' || typeof Image !== 'function') return;
  SEASON_ORDER.forEach((season) => {
    if (!loadedPhotos.has(season)) loadPhotoSource(season);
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
  // Сезон дублируется на <html>: селекторы фото-пейзажей в seasons.css читают
  // html[data-bg-style='photo'][data-season='winter'] .seasons-photo[…]
  if (document.documentElement.dataset.season !== season) {
    document.documentElement.dataset.season = season;
  }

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

  // Фон приложения: фото-пейзаж или сезонный градиент (html[data-bg-style]).
  // Слой картинок грузим сразу после первого кадра, чтобы не задерживать старт.
  applyBgStyle();
  loadSeasonPhotos();

  // Реальное время суток поверх сезонов: рассвет, закат и звёздная ночь
  initDayPhase();

  subscribe(() => {
    const season = getEffectiveSeason();
    updateSwitcher();
    // Переключение «Пейзаж / Градиент» в Настройках применяется мгновенно
    applyBgStyle();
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

/*
 * Палитры частиц. У каждого сезона свой характер:
 *  - зима: мягкие снежинки разной глубины + 15% резких 6-лучевых кристаллов льда;
 *  - весна: лепестки сакуры (нежно-розовые и белые), покачиваются и вращаются;
 *  - лето: тёплые золотисто-белые боке и крошечные солнечные пылинки, парят вверх;
 *  - осень: стилизованные листья (золото, медь, янтарно-алый) с порывом ветра.
 */
const PARTICLE_PALETTES = {
  winter: {
    colors: ['rgba(255, 255, 255, ', 'rgba(214, 240, 255, ', 'rgba(188, 232, 255, '],
    glow: 'rgba(170, 225, 255, 0.45)',
    radius: [1.1, 3.6],
    speed: [16, 48],
    sway: [8, 26],
    glowBlur: 6,
    crystalRatio: 0.15,
  },
  spring: {
    colors: ['rgba(255, 210, 234, ', 'rgba(255, 236, 246, ', 'rgba(255, 255, 255, ', 'rgba(188, 255, 224, '],
    glow: 'rgba(255, 200, 226, 0.42)',
    radius: [3.4, 6.4],
    speed: [12, 30],
    sway: [18, 40],
    glowBlur: 5,
  },
  summer: {
    colors: ['rgba(255, 236, 176, ', 'rgba(255, 255, 255, ', 'rgba(255, 208, 128, '],
    glow: 'rgba(255, 224, 150, 0.5)',
    radius: [1.8, 6.4],
    speed: [4, 15],
    sway: [10, 30],
    glowBlur: 10,
  },
  autumn: {
    colors: ['rgba(255, 196, 110, ', 'rgba(224, 118, 58, ', 'rgba(198, 74, 52, ', 'rgba(255, 224, 150, '],
    glow: 'rgba(255, 170, 96, 0.38)',
    radius: [3.4, 7],
    speed: [20, 54],
    sway: [18, 44],
    glowBlur: 4,
  },
};

/** Плотность частиц: на сколько пикселей ширины приходится одна частица. */
const SEASON_DENSITY = {
  winter: 30,
  spring: 34,
  summer: 26,
  autumn: 32,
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
  time: 0,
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

/** Форма частицы: у каждого сезона свой силуэт (см. PARTICLE_PALETTES). */
function pickShape(season, palette) {
  if (season === 'winter') return Math.random() < palette.crystalRatio ? 'crystal' : 'flake';
  if (season === 'spring') return 'petal';
  if (season === 'summer') return Math.random() < 0.68 ? 'bokeh' : 'dust';
  if (season === 'autumn') return 'leaf';
  return 'flake';
}

function createSeasonParticle(season, { scattered = true, fromBottom = false } = {}) {
  const palette = getPalette(season);
  const shape = pickShape(season, palette);
  // Слой глубины: ближние частицы крупнее, быстрее и заметнее — снег получается многослойным
  const depth = randomBetween(0.45, 1);
  const sizeRange = shape === 'crystal'
    ? [3.2, 5.4]
    : shape === 'dust'
      ? [0.7, 1.5]
      : palette.radius;

  const height = particleCanvas.height;

  return {
    shape,
    depth,
    x: Math.random() * particleCanvas.width,
    y: scattered
      ? Math.random() * height
      : fromBottom
        ? height + randomBetween(10, 90)
        : -randomBetween(10, 90),
    radius: randomBetween(sizeRange[0], sizeRange[1]) * (0.7 + depth * 0.5),
    speed: randomBetween(palette.speed[0], palette.speed[1]) * (0.6 + depth * 0.7),
    swayAmplitude: randomBetween(palette.sway[0], palette.sway[1]) * (0.6 + depth * 0.6),
    swaySpeed: randomBetween(0.4, 1.1),
    phase: Math.random() * Math.PI * 2,
    rotation: Math.random() * Math.PI * 2,
    spin: randomBetween(-1.3, 1.3),
    shimmer: Math.random() * Math.PI * 2,
    shimmerSpeed: randomBetween(1.1, 2.8),
    alpha: Math.min(0.95, randomBetween(0.3, 0.85) * (0.65 + depth * 0.45)),
    color: palette.colors[Math.floor(Math.random() * palette.colors.length)],
    glow: palette.glow,
    glowBlur: palette.glowBlur,
  };
}

function rebuildSeasonParticles() {
  const density = SEASON_DENSITY[particleCanvas.season] ?? 30;
  const count = Math.round(Math.min(64, Math.max(16, particleCanvas.width / density)));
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
        // +25% к альфе: при прозрачности стекла 80–100% снежинки должны быть
        // отчётливо видны прямо за сеткой календаря и карточками Настроек
        alpha: Math.min(1, randomBetween(0.35, 0.85) * SNOW_ALPHA_BOOST),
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
    // Чуть плотнее ореол: снежинки остаются чёткими на светлом и на ночном фоне
    ctx.shadowBlur = 8;
    ctx.shadowColor = 'rgba(210, 240, 255, 0.55)';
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

/** Резкий шестилучевой кристалл льда: три линии через центр + короткие веточки. */
function drawIceCrystal(particle, alpha) {
  const { ctx } = particleCanvas;
  const radius = particle.radius * 1.9;
  ctx.strokeStyle = `${particle.color}${alpha})`;
  ctx.lineWidth = Math.max(0.7, particle.radius * 0.32);
  ctx.beginPath();

  for (let arm = 0; arm < 3; arm += 1) {
    const angle = particle.rotation + (arm * Math.PI) / 3;
    const dx = Math.cos(angle) * radius;
    const dy = Math.sin(angle) * radius;
    ctx.moveTo(particle.x - dx, particle.y - dy);
    ctx.lineTo(particle.x + dx, particle.y + dy);

    // Веточки на обоих концах луча — снежинка читается даже на маленьком экране
    const branch = radius * 0.42;
    for (const side of [-1, 1]) {
      const spike = angle + side * 0.62;
      ctx.moveTo(particle.x + dx, particle.y + dy);
      ctx.lineTo(particle.x + dx + Math.cos(spike) * branch, particle.y + dy + Math.sin(spike) * branch);
    }
  }

  ctx.stroke();
}

/** Лепесток сакуры: овал, который «переворачивается» к зрителю через scaleX(cos). */
function drawPetal(particle, alpha) {
  const { ctx } = particleCanvas;
  const radius = particle.radius * 1.9;
  ctx.save();
  ctx.translate(particle.x, particle.y);
  ctx.rotate(particle.rotation);
  // 2D-перспектива: лепесток поворачивается вокруг своей оси и на миг становится уже
  ctx.scale(Math.max(0.16, Math.abs(Math.cos(particle.rotation * 1.45))), 1);
  ctx.beginPath();
  ctx.moveTo(0, -radius);
  ctx.quadraticCurveTo(radius * 0.95, -radius * 0.24, 0, radius);
  ctx.quadraticCurveTo(-radius * 0.95, -radius * 0.24, 0, -radius);
  ctx.fillStyle = `${particle.color}${alpha})`;
  ctx.fill();
  ctx.restore();
}

/** Осенний лист: стилизованная пластинка с прожилкой, вращается при падении. */
function drawLeaf(particle, alpha) {
  const { ctx } = particleCanvas;
  const radius = particle.radius * 1.9;
  ctx.save();
  ctx.translate(particle.x, particle.y);
  ctx.rotate(particle.rotation);
  ctx.scale(Math.max(0.24, Math.abs(Math.cos(particle.rotation * 1.2))), 1);
  ctx.beginPath();
  ctx.moveTo(0, -radius);
  ctx.quadraticCurveTo(radius * 0.95, -radius * 0.15, 0, radius);
  ctx.quadraticCurveTo(-radius * 0.95, -radius * 0.15, 0, -radius);
  ctx.fillStyle = `${particle.color}${alpha})`;
  ctx.fill();

  ctx.strokeStyle = `rgba(92, 44, 18, ${Math.min(1, alpha * 0.55)})`;
  ctx.lineWidth = Math.max(0.6, particle.radius * 0.16);
  ctx.beginPath();
  ctx.moveTo(0, -radius * 0.9);
  ctx.lineTo(0, radius * 0.9);
  ctx.stroke();
  ctx.restore();
}

/** Летнее боке: мягкий тёплый ореол и светлая сердцевина. */
function drawBokeh(particle, alpha) {
  const { ctx } = particleCanvas;
  const radius = particle.radius * 1.5;
  ctx.fillStyle = `${particle.color}${Math.min(1, alpha * 0.34)})`;
  ctx.beginPath();
  ctx.arc(particle.x, particle.y, radius, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = `${particle.color}${alpha})`;
  ctx.beginPath();
  ctx.arc(particle.x, particle.y, radius * 0.52, 0, Math.PI * 2);
  ctx.fill();
}

/**
 * Отрисовка частицы по её форме. Мерцание (shimmer) у кристаллов и боке —
 * синусоида по альфе: снежинки искрятся, а летние блики плавно дышат.
 */
function drawSeasonParticle(particle) {
  const { ctx } = particleCanvas;
  if (!ctx) return;

  const shimmer = particle.shape === 'crystal' || particle.shape === 'bokeh'
    ? 0.55 + 0.45 * Math.sin(particle.shimmer)
    : 1;
  const alpha = Math.max(0, Math.min(1, particle.alpha * shimmer));
  if (alpha < 0.02) return;

  ctx.shadowBlur = particle.glowBlur;
  ctx.shadowColor = particle.glow;

  if (particle.shape === 'crystal') {
    drawIceCrystal(particle, alpha);
    return;
  }
  if (particle.shape === 'petal') {
    drawPetal(particle, alpha);
    return;
  }
  if (particle.shape === 'leaf') {
    drawLeaf(particle, alpha);
    return;
  }
  if (particle.shape === 'bokeh') {
    drawBokeh(particle, alpha);
    return;
  }

  // Мягкая снежинка / солнечная пылинка
  ctx.fillStyle = `${particle.color}${alpha})`;
  ctx.beginPath();
  ctx.arc(particle.x, particle.y, particle.radius, 0, Math.PI * 2);
  ctx.fill();
}

function drawSeasonFrame() {
  const { ctx, width, height } = particleCanvas;
  if (!ctx) return;

  ctx.clearRect(0, 0, width, height);

  particleCanvas.particles.forEach(drawSeasonParticle);

  ctx.shadowBlur = 0;
  ctx.shadowColor = 'transparent';
  drawWeatherParticles();
}

/** Движение частицы: у каждого сезона свой характер полёта. */
function updateSeasonParticle(particle, delta, time) {
  particle.phase += particle.swaySpeed * delta;
  particle.shimmer += particle.shimmerSpeed * delta;
  particle.rotation += particle.spin * delta;

  switch (particle.shape) {
    case 'bokeh':
    case 'dust':
      // Летний воздух: боке и пылинки медленно всплывают и уходят вбок
      particle.y -= particle.speed * delta;
      particle.x += Math.sin(particle.phase * 0.8) * particle.swayAmplitude * delta + particle.depth * 9 * delta;
      break;
    case 'leaf':
      // Осенний порыв ветра: общая тяга + личный ритм покачивания
      particle.y += particle.speed * delta;
      particle.x += (Math.sin(particle.phase) * particle.swayAmplitude + Math.sin(time * 0.35) * 36) * delta;
      break;
    case 'petal':
      // Лепесток качается по синусоиде и одновременно вращается
      particle.y += particle.speed * delta;
      particle.x += Math.sin(particle.phase) * particle.swayAmplitude * delta;
      break;
    default:
      // Снежинки и кристаллы льда
      particle.y += particle.speed * delta;
      particle.x += Math.sin(particle.phase) * particle.swayAmplitude * delta;
  }
}

/** Частица ушла за край экрана: возвращаем её с противоположной стороны. */
function recycleSeasonParticle(particle) {
  const rising = particle.shape === 'bokeh' || particle.shape === 'dust';
  Object.assign(particle, createSeasonParticle(particleCanvas.season, {
    scattered: false,
    fromBottom: rising,
  }));
}

function animateSeasonParticles(timestamp) {
  if (!particleCanvas.ctx) return;

  const delta = particleCanvas.lastTime
    ? Math.min(0.05, (timestamp - particleCanvas.lastTime) / 1000)
    : 0.016;
  particleCanvas.lastTime = timestamp;
  particleCanvas.time += delta;

  const { width, height, time } = particleCanvas;

  particleCanvas.particles.forEach((particle) => {
    updateSeasonParticle(particle, delta, time);

    const rising = particle.shape === 'bokeh' || particle.shape === 'dust';
    if (rising) {
      if (particle.y + particle.radius < -50) recycleSeasonParticle(particle);
    } else if (particle.y - particle.radius > height + 40) {
      recycleSeasonParticle(particle);
    }

    if (particle.x < -80) particle.x = width + 60;
    if (particle.x > width + 80) particle.x = -60;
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
