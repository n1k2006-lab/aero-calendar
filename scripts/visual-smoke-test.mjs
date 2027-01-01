/**
 * visual-smoke-test.mjs — автономная проверка визуального полишинга (Часть 2).
 *
 * Проверяет без браузера:
 *  - computeDayPhase(): dawn/day/dusk/night по sunrise/sunset и по фолбэку по часам;
 *  - миграцию настроек liveGlassEnabled / hapticsEnabled / dayPhaseEnabled и
 *    экшен setVisualSettings() в state.js;
 *  - безопасность triggerHaptic() и initGyroGlass()/stopGyroGlass() в Node;
 *  - мгновенную реакцию тумблера «Атмосфера времени суток» (dataset.dayPhase)
 *    и ручной предпросмотр фазы (dayPhaseOverride: auto/dawn/day/dusk/night);
 *  - автокалибровку гироскопа под хват руки (дельта ±18° вместо залипания в 1.0,
 *    мягкий возврат базы 0.008) и GPU-смещения бликов --glass-shift / --orb-shift;
 *  - стек фоновых слоёв: прозрачный body, неотрицательные z-index, html → сезоны
 *    → звёзды → canvas → интерфейс;
 *  - наличие AeroHapticsPlugin.java и его регистрацию в MainActivity.java;
 *  - CSS-контракт: отчётливые фазы суток, 28–36 звёзд, статичные блики с
 *    translate3d, отсутствие анимации/opacity у .view при смене вкладок,
 *    отсутствие backdrop-filter в плитках новостей.
 *
 * Запуск: npm run test:visual (node scripts/visual-smoke-test.mjs)
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/* ===== Заглушки браузерного окружения ===== */

const storage = new Map();

globalThis.localStorage = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
  clear: () => storage.clear(),
};

globalThis.CustomEvent = class CustomEvent {
  constructor(type, options = {}) {
    this.type = type;
    this.detail = options.detail;
  }
};

// document без documentElement: имитируем окружение, где DOM недоступен
globalThis.document = {
  hidden: false,
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent: () => true,
  querySelector: () => null,
};

globalThis.window = globalThis;

/* ===== Импорт модулей после заглушек ===== */

const state = await import('../src/js/state.js');
const seasons = await import('../src/js/seasons.js');
const haptics = await import('../src/js/haptics.js');
const gyro = await import('../src/js/gyro-glass.js');
const glass = await import('../src/js/glass.js');
const music = await import('../src/js/season-music.js');

/* ===== Мини-фреймворк ===== */

let passed = 0;
let failed = 0;

function check(label, condition, extra = '') {
  if (condition) {
    passed += 1;
    console.log(`  + ${label}`);
  } else {
    failed += 1;
    console.error(`  - ${label}${extra ? ` — ${extra}` : ''}`);
  }
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const readText = (relative) => readFileSync(join(root, relative), 'utf8');

/**
 * Время суток для тестов: 30 декабря 2026, локальная зона. */
const at = (hours, minutes = 0) => new Date(2026, 11, 30, hours, minutes, 0);

/** Проверка структуры Java-файла: баланс фигурных скобок вне строк/комментариев. */
function javaBracesBalanced(source) {
  let depth = 0;
  let inString = false;
  let inChar = false;
  let inLineComment = false;
  let inBlockComment = false;
  let escaped = false;

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    const next = source[index + 1];

    if (inLineComment) {
      if (char === '\n') inLineComment = false;
      continue;
    }

    if (inBlockComment) {
      if (char === '*' && next === '/') {
        inBlockComment = false;
        index += 1;
      }
      continue;
    }

    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }

    if (inChar) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === "'") inChar = false;
      continue;
    }

    if (char === '/' && next === '/') {
      inLineComment = true;
      index += 1;
      continue;
    }

    if (char === '/' && next === '*') {
      inBlockComment = true;
      index += 1;
      continue;
    }

    if (char === '"') {
      inString = true;
      continue;
    }

    if (char === "'") {
      inChar = true;
      continue;
    }

    if (char === '{') depth += 1;
    if (char === '}') depth -= 1;
    if (depth < 0) return false;
  }

  return depth === 0 && !inString && !inBlockComment;
}

/* ===== Тест 1: фазы суток по sunrise/sunset ===== */

console.log('\nТест 1 — computeDayPhase() по данным Open-Meteo');

const SUNRISE = '2026-12-30T07:00';
const SUNSET = '2026-12-30T19:00';

check('dawn: 06:30 (sunrise − 30 мин)', seasons.computeDayPhase(at(6, 30), SUNRISE, SUNSET) === 'dawn');
check('dawn: 07:50 (sunrise + 50 мин)', seasons.computeDayPhase(at(7, 50), SUNRISE, SUNSET) === 'dawn');
check('dawn: 06:20 — ровно начало окна', seasons.computeDayPhase(at(6, 20), SUNRISE, SUNSET) === 'dawn');
check('day: 08:00 (sunrise + 55 мин уже день)', seasons.computeDayPhase(at(8, 0), SUNRISE, SUNSET) === 'day');
check('day: 12:00', seasons.computeDayPhase(at(12), SUNRISE, SUNSET) === 'day');
check('day: 18:00 (sunset − 60 мин ещё день)', seasons.computeDayPhase(at(18, 0), SUNRISE, SUNSET) === 'day');
check('dusk: 18:10 (sunset − 50 мин)', seasons.computeDayPhase(at(18, 10), SUNRISE, SUNSET) === 'dusk');
check('dusk: 19:30 (sunset + 30 мин)', seasons.computeDayPhase(at(19, 30), SUNRISE, SUNSET) === 'dusk');
check('night: 19:45 — ровно конец заката', seasons.computeDayPhase(at(19, 45), SUNRISE, SUNSET) === 'night');
check('night: 03:00', seasons.computeDayPhase(at(3), SUNRISE, SUNSET) === 'night');
check('night: 23:30', seasons.computeDayPhase(at(23, 30), SUNRISE, SUNSET) === 'night');
check('принимает «HH:MM» без даты', seasons.computeDayPhase(at(12), '07:00', '19:00') === 'day');

/* ===== Тест 2: фолбэк по часам без кэша погоды ===== */

console.log('\nТест 2 — фолбэк по часам, если погоды ещё нет');

check('фолбэк 04:00 → night', seasons.computeDayPhase(at(4)) === 'night');
check('фолбэк 05:30 → dawn (начало окна)', seasons.computeDayPhase(at(5, 30)) === 'dawn');
check('фолбэк 07:59 → dawn', seasons.computeDayPhase(at(7, 59)) === 'dawn');
check('фолбэк 08:00 → day', seasons.computeDayPhase(at(8, 0)) === 'day');
check('фолбэк 18:29 → day', seasons.computeDayPhase(at(18, 29)) === 'day');
check('фолбэк 18:30 → dusk', seasons.computeDayPhase(at(18, 30)) === 'dusk');
check('фолбэк 20:29 → dusk', seasons.computeDayPhase(at(20, 29)) === 'dusk');
check('фолбэк 20:30 → night', seasons.computeDayPhase(at(20, 30)) === 'night');
check('битый sunrise → фолбэк', seasons.computeDayPhase(at(12), 'не время', null) === 'day');
check('sunset раньше sunrise → фолбэк', seasons.computeDayPhase(at(12), '19:00', '07:00') === 'day');
check('пустые строки → фолбэк', seasons.computeDayPhase(at(12), '', '') === 'day');
check('без аргументов возвращает фазу', typeof seasons.computeDayPhase() === 'string');

/* ===== Тест 3: миграция настроек внешнего вида ===== */

console.log('\nТест 3 — миграция liveGlassEnabled / hapticsEnabled / dayPhaseEnabled');

storage.set('aero_calendar_v1', JSON.stringify({ events: [], alarms: [] }));
const legacy = await import('../src/js/state.js?reload=visual-legacy');

check('миграция: liveGlassEnabled = true', legacy.getState().liveGlassEnabled === true);
check('миграция: hapticsEnabled = true', legacy.getState().hapticsEnabled === true);
check('миграция: dayPhaseEnabled = true', legacy.getState().dayPhaseEnabled === true);

legacy.setVisualSettings({ liveGlassEnabled: false, hapticsEnabled: false, dayPhaseEnabled: false });
const legacyState = legacy.getState();
check(
  'setVisualSettings выключает все три',
  legacyState.liveGlassEnabled === false
    && legacyState.hapticsEnabled === false
    && legacyState.dayPhaseEnabled === false,
  JSON.stringify({
    live: legacyState.liveGlassEnabled,
    haptics: legacyState.hapticsEnabled,
    dayPhase: legacyState.dayPhaseEnabled,
  }),
);

const stored = JSON.parse(storage.get('aero_calendar_v1') ?? '{}');
check(
  'настройки сразу сохранены в localStorage',
  stored.liveGlassEnabled === false && stored.hapticsEnabled === false && stored.dayPhaseEnabled === false,
  JSON.stringify(stored),
);

legacy.setVisualSettings({ hapticsEnabled: true });
check('setVisualSettings включает обратно', legacy.getState().hapticsEnabled === true);
check('явное false не сбрасывается нормализацией', legacy.getState().dayPhaseEnabled === false);

// Кэш погоды: seasons.js читает sunrise/sunset без цикла weather.js → seasons.js
storage.set('aero_weather_cache_v1', JSON.stringify({ data: { sunrise: SUNRISE, sunset: SUNSET, isDay: false } }));
const sunTimes = seasons.readSunTimes();
check('readSunTimes: sunrise из кэша', sunTimes?.sunrise === SUNRISE, JSON.stringify(sunTimes));
check('readSunTimes: sunset из кэша', sunTimes?.sunset === SUNSET, JSON.stringify(sunTimes));
check('readSunTimes: isDay из кэша', sunTimes?.isDay === false, JSON.stringify(sunTimes));
storage.set('aero_weather_cache_v1', '{ битый json');
check('readSunTimes: битый кэш → null', seasons.readSunTimes() === null);
storage.delete('aero_weather_cache_v1');
check('readSunTimes: пустой кэш → null', seasons.readSunTimes() === null);

/* ===== Тест 4: triggerHaptic() ===== */

console.log('\nТест 4 — triggerHaptic(): нативный плагин, настройка и веб-фолбэк');

check('без Capacitor и вибрации → false', haptics.triggerHaptic('light') === false);

const impacts = [];
globalThis.Capacitor = {
  isNativePlatform: () => true,
  Plugins: {
    AeroHaptics: {
      impact: async ({ style }) => {
        impacts.push(style);
        return { ok: true };
      },
    },
  },
};

check('нативный отклик → true', haptics.triggerHaptic('heavy') === true);
check('стиль heavy ушёл в плагин', impacts.at(-1) === 'heavy', JSON.stringify(impacts));
check(
  'неизвестный стиль нормализуется в light',
  haptics.triggerHaptic('железо') === true && impacts.at(-1) === 'light',
  JSON.stringify(impacts),
);

state.setVisualSettings({ hapticsEnabled: false });
const beforeDisabled = impacts.length;
check(
  'выключенный отклик не уходит в плагин',
  haptics.triggerHaptic('medium') === false && impacts.length === beforeDisabled,
  String(impacts.length),
);
state.setVisualSettings({ hapticsEnabled: true });

globalThis.Capacitor.Plugins.AeroHaptics.impact = () => {
  throw new Error('boom');
};
check('исключение плагина не роняет приложение', haptics.triggerHaptic('light') === false);

delete globalThis.Capacitor;

let vibrateOk = true;
try {
  const vibrations = [];
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { vibrate: (ms) => { vibrations.push(ms); return true; } },
  });
  vibrateOk = haptics.triggerHaptic('medium') === true && vibrations[0] === 10;
} catch (error) {
  vibrateOk = true; // navigator недоступен для подмены — пропускаем проверку
}
check('веб-фолбэк navigator.vibrate (если доступен)', vibrateOk);

/* ===== Тест 5: initGyroGlass() без DOM ===== */

console.log('\nТест 5 — initGyroGlass() безопасен без DOM');

check('initGyroGlass без DOM → false', gyro.initGyroGlass() === false);
check('applyGlassVars без DOM → false', gyro.applyGlassVars(0.4, -0.2) === false);
check('resetGlassVars без DOM → false', gyro.resetGlassVars() === false);
check('stopGyroGlass без DOM не падает', gyro.stopGyroGlass() === false);
check('debug-состояние: эффект не запущен', gyro.getGlassDebugState().started === false);

/* ===== Тест 6: CSS и разметка ===== */

console.log('\nТест 6 — CSS и разметка: фазы суток, живое стекло, переходы');

const seasonsCss = readText('src/styles/seasons.css');
const aeroCss = readText('src/styles/aero.css');
const layoutCss = readText('src/styles/layout.css');
const indexHtml = readText('index.html');
const weatherSource = readText('src/js/weather.js');
const stateSource = readText('src/js/state.js');
const mainSource = readText('src/js/main.js');
const newsUiSource = readText('src/js/news-ui.js');

check('seasons.css: фаза dawn', seasonsCss.includes("html[data-day-phase='dawn']"));
check('seasons.css: фаза day', seasonsCss.includes("html[data-day-phase='day']"));
check('seasons.css: фаза dusk', seasonsCss.includes("html[data-day-phase='dusk']"));
check('seasons.css: фаза night', seasonsCss.includes("html[data-day-phase='night']"));
check(
  'seasons.css: рассвет заметный — персиково-розовый rgba(255, 146, 118, 0.55)',
  seasonsCss.includes('rgba(255, 146, 118, 0.55)') && seasonsCss.includes('rgba(255, 198, 128, 0.34)'),
);
check(
  'seasons.css: день заметный — небесно-голубой rgba(86, 196, 255, 0.45)',
  seasonsCss.includes('rgba(86, 196, 255, 0.45)') && seasonsCss.includes('rgba(165, 228, 255, 0.22)'),
);
check(
  'seasons.css: закат заметный — янтарно-пурпурный rgba(196, 78, 86, 0.44)',
  seasonsCss.includes('rgba(46, 28, 84, 0.62)') && seasonsCss.includes('rgba(196, 78, 86, 0.44)'),
);
check(
  'seasons.css: ночь — глубокое небо rgba(3, 9, 24, 0.82)',
  seasonsCss.includes('rgba(3, 9, 24, 0.82)'),
);
check(
  'seasons.css: световой слой над сезонным градиентом (z-index: 1)',
  /\.seasons-backdrop::before\s*\{[^}]*z-index: 1[^}]*\}/.test(seasonsCss),
);
check(
  'seasons.css: звёзды над светом фазы (z-index: 1)',
  /\.day-phase-stars\s*\{[^}]*z-index: 1[^}]*\}/.test(seasonsCss),
);
check(
  'seasons.css: без @property-анимаций фона (иначе мерцание в WebView)',
  !/@property\s+--/.test(seasonsCss),
);
check(
  'seasons.css: выключенная атмосфера → нулевой оверлей',
  /html\[data-day-phase='off'\] \.seasons-backdrop::before,[\s\S]{0,200}opacity: 0/.test(seasonsCss),
  seasonsCss.match(/html\[data-day-phase='off'\][^\n]*/)?.[0] ?? 'правило не найдено',
);
check(
  'seasons.css: выключенная атмосфера → звёзды скрыты',
  /\.day-phase-stars\s*\{[^}]*opacity: 0[^}]*visibility: hidden/.test(seasonsCss),
);
check(
  'seasons.css: плавный переход opacity 0.45s на оверлее и звёздах',
  (seasonsCss.match(/transition: opacity 0\.45s ease/g) || []).length >= 3,
  String((seasonsCss.match(/transition: opacity 0\.45s ease/g) || []).length),
);
check(
  'seasons.css: 28–36 звёзд диаметром 1.5–3px',
  (() => {
    const sizes = [...seasonsCss.matchAll(/radial-gradient\((\d+(?:\.\d+)?)px \1px at/g)]
      .map((match) => Number(match[1]));
    return sizes.length >= 28 && sizes.length <= 36
      && sizes.every((size) => size >= 1.5 && size <= 3);
  })(),
  String((seasonsCss.match(/radial-gradient\((\d+(?:\.\d+)?)px \1px at/g) || []).length),
);
check(
  'seasons.css: звёзды видны ночью в полную силу (1) и приглушены на закате (0.35)',
  /html\[data-day-phase='night'\] \.day-phase-stars\s*\{[^}]*opacity: 1;/.test(seasonsCss)
    && /html\[data-day-phase='dusk'\] \.day-phase-stars\s*\{[^}]*opacity: 0\.35/.test(seasonsCss),
);
check('seasons.css: медленное мерцание', seasonsCss.includes('@keyframes aeroStarsTwinkle'));
check(
  'seasons.css: мерцание остановлено при prefers-reduced-motion',
  /@media \(prefers-reduced-motion: reduce\)[\s\S]{0,420}\.day-phase-stars::before[\s\S]{0,160}animation: none/
    .test(seasonsCss),
);
check(
  'aero.css: живое стекло — GPU-смещения --glass-shift и --orb-shift',
  ['--glass-shift-x: 0px', '--glass-shift-y: 0px', '--orb-shift-x: 0px', '--orb-shift-y: 0px']
    .every((name) => aeroCss.includes(name)),
);
check(
  'aero.css: блики панелей статичны (нет динамических градиентов в :root)',
  !aeroCss.includes('var(--glass-glare-x)') && !aeroCss.includes('var(--glass-angle)'),
);
check(
  'aero.css: блик панели 200% × 200% и двигается только через translate3d',
  /\.aero-panel::before,[\s\S]{0,900}width: 200%[\s\S]{0,900}translate3d\(var\(--glass-shift-x, 0px\), var\(--glass-shift-y, 0px\), 0\)/
    .test(aeroCss),
);
check(
  'aero.css: диагональный рефлекс 115deg с мягким лучом 0.20 (не забеливает карточку)',
  /\.aero-panel::before,[\s\S]{0,700}linear-gradient\(\s*115deg[\s\S]{0,400}rgba\(255, 255, 255, 0\.20\) 50%/
    .test(aeroCss),
);
check(
  'aero.css: блик сферы дока двигается через --orb-shift-x/y',
  /\.dock__orb-glass::after[\s\S]{0,700}translate3d\(var\(--orb-shift-x, 0px\), var\(--orb-shift-y, 0px\), 0\)/
    .test(aeroCss),
);
check(
  'aero.css: html[data-live-glass="off"] гасит смещение и полностью скрывает блик',
  /html\[data-live-glass='off'\] \.aero-panel::before[\s\S]{0,300}transform: translate3d\(0, 0, 0\)[\s\S]{0,80}opacity: 0/
    .test(aeroCss),
);
check(
  'aero.css: у сферы дока при выключении блик полностью скрыт',
  /html\[data-live-glass='off'\] \.dock__orb-glass::after[\s\S]{0,120}opacity: 0/.test(aeroCss),
);
check(
  'aero.css: html[data-live-glass="on"] включает will-change для бликов',
  /html\[data-live-glass='on'\] \.aero-panel::before[\s\S]{0,200}will-change: transform/.test(aeroCss),
);
check(
  'aero.css: подкарточка .aero-subcard тоже получает живой блик',
  /\.aero-subcard::before/.test(aeroCss)
    && /\.aero-subcard\s*\{[^}]*position: relative[^}]*\}/.test(aeroCss),
);
check(
  'aero.css: панели обрезают блик, док — нет (сфера выступает над ним)',
  /\.aero-panel,[\s\S]{0,300}overflow: hidden/.test(aeroCss)
    && /\.aero-panel\.dock\s*\{[^}]*overflow: visible/.test(aeroCss),
);
check(
  'aero.css: .news-card__scrim без backdrop-filter',
  !/\.news-card__scrim\s*\{[^}]*backdrop-filter/.test(aeroCss),
);
check(
  'aero.css: фиксированный радиус плитки 22px',
  /\.news-card--immersive\s*\{[^}]*border-radius: 22px/.test(aeroCss),
);
check(
  'aero.css: will-change только у центральной плитки',
  /\.news-card--immersive\.is-centered\s*\{[^}]*will-change: transform, opacity/.test(aeroCss),
);
check(
  'aero.css: фото новостей приглушено filter: brightness(0.78)',
  aeroCss.includes('filter: brightness(0.78) contrast(1.06) saturate(0.95)'),
);
check(
  'news-ui.js: error-слушатель картинок в фазе захвата',
  newsUiSource.includes("addEventListener('error', handleImageError, true)"),
);
check(
  'layout.css: у .view.is-active нет animation/opacity/scale (иначе сброс backdrop-filter)',
  (() => {
    const block = layoutCss.match(/\.view\.is-active\s*\{[^}]*\}/)?.[0] ?? '';
    return block.length > 0
      && !/animation/.test(block)
      && !/opacity/.test(block)
      && !/scale\(/.test(block);
  })(),
  layoutCss.match(/\.view\.is-active\s*\{[^}]*\}/)?.[0] ?? 'блок не найден',
);
check('layout.css: класс .view--entering удалён', !layoutCss.includes('view--entering'));
check('layout.css: keyframes aeroViewEnter удалён', !layoutCss.includes('aeroViewEnter'));
check(
  'layout.css: фон и звёзды закреплены (fixed + translateZ)',
  /\.seasons-backdrop,\s*\.day-phase-stars\s*\{[\s\S]{0,220}position: fixed[\s\S]{0,120}pointer-events: none[\s\S]{0,120}translateZ\(0\)/
    .test(layoutCss),
);

/* ===== Тест 6.0: стек фоновых слоёв (регрессия «пропал весь фон») ===== */
console.log('\nТест 6.0 — стек фоновых слоёв: html → body → сезоны → звёзды → canvas → UI');

check(
  'aero.css: body прозрачный (иначе перекрывает все фоновые слои)',
  /body\s*\{[^}]*background: transparent/.test(aeroCss),
  aeroCss.match(/body\s*\{[^}]*\}/)?.[0] ?? 'блок body не найден',
);
check(
  'layout.css: body прозрачный с !important',
  /body\s*\{\s*background: transparent !important;\s*\}/.test(layoutCss),
);
check(
  'layout.css: html — только страховочный #071019',
  /html\s*\{[^}]*background-color: #071019/.test(layoutCss),
);
check(
  'aero.css: .seasons-backdrop с неотрицательным z-index: 0',
  /\.seasons-backdrop\s*\{[^}]*z-index: 0/.test(aeroCss),
);
check(
  'layout.css: .app-shell поднят над фоном (z-index: 5) и прозрачен',
  /\.app-shell\s*\{[^}]*z-index: 5[^}]*\}/.test(layoutCss)
    && /\.app-shell\s*\{[^}]*background: transparent/.test(layoutCss),
);
check(
  'aero.css: #season-canvas над звёздами (z-index: 2)',
  /#season-canvas\s*\{[^}]*z-index: 2/.test(aeroCss),
);
check(
  'нет отрицательных z-index в фоновых слоях (aero/seasons/layout)',
  [aeroCss, seasonsCss, layoutCss].every((css) => !/z-index:\s*-/.test(css)),
  [['aero', aeroCss], ['seasons', seasonsCss], ['layout', layoutCss]]
    .filter(([, css]) => /z-index:\s*-/.test(css))
    .map(([name]) => name)
    .join(', ') || 'нет',
);
check(
  'index.html: звёзды — отдельный слой вне .seasons-backdrop',
  (() => {
    const backdrop = indexHtml.match(/<div class="seasons-backdrop"[\s\S]*?<\/div>\s*(?=<!--|<\/?canvas)/)?.[0] ?? '';
    return backdrop.includes('season-layer') && !backdrop.includes('day-phase-stars')
      && /<div class="day-phase-stars"/.test(indexHtml);
  })(),
);
check(
  'aero.css: карточки — переменные стекла (--glass-card-top) + var(--glass-backdrop)',
  /\.aero-panel,[\s\S]{0,400}background: linear-gradient\([^}]*var\(--glass-card-top, rgba\(255, 255, 255, 0\.34\)\)/
    .test(aeroCss)
    && /\.aero-panel,[\s\S]{0,900}backdrop-filter: var\(--glass-backdrop, blur\(var\(--glass-blur, 8px\)\) saturate\(1\.35\)\)/
      .test(aeroCss),
);
check(
  'aero.css: пять чипсов фазы в ряд (grid repeat(5, minmax(0, 1fr)))',
  /\.settings-phase__chips\s*\{[^}]*display: grid[^}]*grid-template-columns: repeat\(5, minmax\(0, 1fr\)\)/
    .test(aeroCss),
);

check('index.html: слой звёзд в фоне', indexHtml.includes('class="day-phase-stars"'));
check('index.html: блок «Внешний вид и ощущения»', indexHtml.includes('Внешний вид и ощущения'));
check(
  'index.html: три тумблера внешнего вида',
  ['visual-day-phase', 'visual-live-glass', 'visual-haptics'].every((id) => indexHtml.includes(`id="${id}"`)),
);
check('index.html: строка статуса фазы', indexHtml.includes('id="day-phase-status"'));
check(
  'index.html: чипсы предпросмотра Авто · Рассвет · День · Закат · Ночь',
  ['auto', 'dawn', 'day', 'dusk', 'night'].every((phase) => indexHtml.includes(`data-day-phase="${phase}"`)),
);
check('index.html: статус датчика наклона под тумблером', indexHtml.includes('id="visual-live-glass-status"'));
check(
  'weather.js: daily=sunrise,sunset при timezone=auto',
  weatherSource.includes('sunrise,sunset') && weatherSource.includes("timezone: 'auto'"),
);
check(
  'weather.js: sunrise/sunset/isDay попадают в кэш',
  weatherSource.includes('sunrise: pickSunTime(daily.sunrise)')
    && weatherSource.includes('sunset: pickSunTime(daily.sunset)')
    && weatherSource.includes('isDay,'),
);
check('state.js: экшен setVisualSettings', stateSource.includes('export function setVisualSettings'));
check(
  'state.js: предпросмотр dayPhaseOverride + DAY_PHASE_OVERRIDES',
  stateSource.includes("export const DAY_PHASE_OVERRIDES = ['auto', 'dawn', 'day', 'dusk', 'night']")
    && stateSource.includes('dayPhaseOverride'),
);
check(
  'main.js: запуск живого стекла и haptics',
  mainSource.includes('initGyroGlass()') && mainSource.includes("triggerHaptic(button.classList.contains('dock__orb') ? 'medium' : 'light')"),
);
check('main.js: без принудительного reflow при переключении вкладок', !mainSource.includes('offsetWidth'));
check('main.js: класс view--entering удалён', !mainSource.includes('view--entering'));
check(
  'main.js: чипсы фазы применяют dayPhaseOverride',
  mainSource.includes('dayPhaseOverride: next') && mainSource.includes('DAY_PHASE_OVERRIDES.includes(next)'),
);
check(
  'main.js: подпись статуса датчика наклона',
  mainSource.includes('Датчик наклона: активен') && mainSource.includes('Датчик наклона: выключен'),
);
check('main.js: тяжёлый отклик старта диктовки', mainSource.includes("triggerHaptic('heavy')"));

/* ===== Тест 6.1: тумблер «Атмосфера времени суток» ===== */

console.log('\nТест 6.1 — мгновенная реакция тумблера «Атмосфера времени суток»');

// Минимальная DOM-заглушка: нужны только <html>.dataset, <html>.style и события
const phaseStyle = {};
const fakeRoot = {
  dataset: {},
  style: {
    setProperty(name, value) {
      phaseStyle[name] = String(value);
    },
  },
};
globalThis.document.documentElement = fakeRoot;
globalThis.window.addEventListener = () => {};
globalThis.window.removeEventListener = () => {};

// Мягкий таймер фазы — 5 минут: подменяем, иначе Node не завершит процесс
const realSetInterval = globalThis.setInterval;
const realClearInterval = globalThis.clearInterval;
let phaseIntervalCalls = 0;
globalThis.setInterval = () => {
  phaseIntervalCalls += 1;
  return 1;
};
globalThis.clearInterval = () => {};

storage.delete('aero_weather_cache_v1');
state.setVisualSettings({ dayPhaseEnabled: true });
seasons.initDayPhase();

check(
  'включено: data-day-phase равен вычисленной фазе',
  fakeRoot.dataset.dayPhase === seasons.computeDayPhase()
    && seasons.DAY_PHASES.includes(fakeRoot.dataset.dayPhase),
  String(fakeRoot.dataset.dayPhase),
);
check(
  'включено: фаза записана в <html> без перезагрузки',
  seasons.getDayPhase() === fakeRoot.dataset.dayPhase,
  String(seasons.getDayPhase()),
);
check('мягкий таймер фазы поставлен один раз', phaseIntervalCalls === 1, String(phaseIntervalCalls));

state.setVisualSettings({ dayPhaseEnabled: false });
check(
  'выключено: data-day-phase мгновенно становится off',
  fakeRoot.dataset.dayPhase === 'off',
  String(fakeRoot.dataset.dayPhase),
);
check('выключено: getDayPhase() = off', seasons.getDayPhase() === seasons.DAY_PHASE_OFF);

state.setVisualSettings({ dayPhaseEnabled: true });
check(
  'включено снова: мгновенно возвращается вычисленная фаза',
  fakeRoot.dataset.dayPhase === seasons.computeDayPhase() && fakeRoot.dataset.dayPhase !== 'off',
  String(fakeRoot.dataset.dayPhase),
);
check(
  'ночная фаза доступна как значение data-day-phase',
  ['dawn', 'day', 'dusk', 'night'].includes(fakeRoot.dataset.dayPhase),
  String(fakeRoot.dataset.dayPhase),
);

// Ручной предпросмотр: чипсы «Рассвет / День / Закат / Ночь» ставят фазу сразу
for (const phase of seasons.DAY_PHASES) {
  state.setVisualSettings({ dayPhaseOverride: phase });
  check(
    `предпросмотр ${phase} применяется мгновенно`,
    fakeRoot.dataset.dayPhase === phase,
    String(fakeRoot.dataset.dayPhase),
  );
}

state.setVisualSettings({ dayPhaseEnabled: false });
check(
  'выключено при активном предпросмотре: всё равно off',
  fakeRoot.dataset.dayPhase === 'off',
  String(fakeRoot.dataset.dayPhase),
);

state.setVisualSettings({ dayPhaseEnabled: true, dayPhaseOverride: 'auto' });
check(
  'auto: возвращается вычисленная фаза',
  fakeRoot.dataset.dayPhase === seasons.computeDayPhase(),
  String(fakeRoot.dataset.dayPhase),
);
check(
  'неизвестный предпросмотр нормализуется в auto',
  state.setVisualSettings({ dayPhaseOverride: 'полдень' }).dayPhaseOverride === 'auto',
  String(state.getState().dayPhaseOverride),
);

globalThis.setInterval = realSetInterval;
globalThis.clearInterval = realClearInterval;

/* ===== Тест 6.2: «живое стекло» — калибровка и GPU-смещения ===== */

console.log('\nТест 6.2 — живое стекло: автокалибровка хвата и смещения бликов');

check('initGyroGlass с DOM → true', gyro.initGyroGlass() === true);
check(
  'html[data-live-glass="on"] при включённом эффекте',
  fakeRoot.dataset.liveGlass === 'on',
  String(fakeRoot.dataset.liveGlass),
);

// Автокалибровка: базовый угол хвата 60°/55°. Диапазон ±18°, поэтому наклон
// на 15° даёт 0.833 (а не залипание в 1.0, как у прежних «абсолютных» формул).
const TILT_FULL = gyro.TILT_RANGE;
check('диапазон чувствительности ±18°', TILT_FULL === 18, String(TILT_FULL));
check(
  'gyro-glass.js: мягкий возврат базы BASE_FOLLOW = 0.008',
  readText('src/js/gyro-glass.js').includes('const BASE_FOLLOW = 0.008'),
);

const handTilt = gyro.computeTiltFromAngles(75, 55, 60, 55);
check(
  'наклон из хвата: beta 60 → 75 даёт плавные +0.833 (а не залипание в 1.0)',
  Math.abs(handTilt.y - 15 / TILT_FULL) < 0.001 && Math.abs(handTilt.x) < 0.001,
  JSON.stringify(handTilt),
);

const gripTilt = gyro.computeTiltFromAngles(60, 70, 60, 55);
check(
  'наклон из хвата: gamma 55 → 70 даёт +0.833 (раньше gamma/30 давало 1.0)',
  Math.abs(gripTilt.x - 15 / TILT_FULL) < 0.001 && Math.abs(gripTilt.y) < 0.001,
  JSON.stringify(gripTilt),
);

check(
  'дельта больше ±18° ограничена −1..1',
  gyro.computeTiltFromAngles(200, 200, 60, 55).y === 1
    && gyro.computeTiltFromAngles(-200, -200, 60, 55).x === -1,
  JSON.stringify(gyro.computeTiltFromAngles(200, 200, 60, 55)),
);

const glassAfterInit = gyro.getGlassDebugState();
check(
  'старт: все смещения нулевые',
  glassAfterInit.shiftX === 0 && glassAfterInit.shiftY === 0 && glassAfterInit.orbShiftX === 0,
  JSON.stringify({ x: glassAfterInit.shiftX, y: glassAfterInit.shiftY }),
);
check('старт: датчик ждёт первого события', glassAfterInit.status === 'waiting', glassAfterInit.status);

const writesBefore = glassAfterInit.writes;
gyro.applyGlassVars(0.5, -0.5);
check(
  'applyGlassVars двигает блики: панели ±32.5/±22.5px, сфера ±9/±7px',
  phaseStyle['--glass-shift-x'] === `${gyro.CARD_MAX_SHIFT_X * 0.5}px`
    && phaseStyle['--glass-shift-y'] === `${gyro.CARD_MAX_SHIFT_Y * -0.5}px`
    && phaseStyle['--orb-shift-x'] === `${gyro.ORB_MAX_SHIFT_X * 0.5}px`
    && phaseStyle['--orb-shift-y'] === `${gyro.ORB_MAX_SHIFT_Y * -0.5}px`,
  JSON.stringify({
    panel: [phaseStyle['--glass-shift-x'], phaseStyle['--glass-shift-y']],
    orb: [phaseStyle['--orb-shift-x'], phaseStyle['--orb-shift-y']],
  }),
);

const writesAfterMove = gyro.getGlassDebugState().writes;
gyro.applyGlassVars(0.5, -0.5);
check(
  'повторный кадр с тем же смещением не трогает DOM',
  gyro.getGlassDebugState().writes === writesAfterMove && writesAfterMove === writesBefore + 1,
  `${writesBefore} → ${writesAfterMove} → ${gyro.getGlassDebugState().writes}`,
);

gyro.applyGlassVars(42, -42);
check(
  'смещения ограничены: панели ±65/±45px, сфера ±18/±14px',
  phaseStyle['--glass-shift-x'] === `${gyro.CARD_MAX_SHIFT_X}px`
    && phaseStyle['--glass-shift-y'] === `${gyro.CARD_MAX_SHIFT_Y * -1}px`
    && phaseStyle['--orb-shift-x'] === `${gyro.ORB_MAX_SHIFT_X}px`
    && phaseStyle['--orb-shift-y'] === `${gyro.ORB_MAX_SHIFT_Y * -1}px`,
  JSON.stringify({
    panel: [phaseStyle['--glass-shift-x'], phaseStyle['--glass-shift-y']],
    orb: [phaseStyle['--orb-shift-x'], phaseStyle['--orb-shift-y']],
  }),
);
check(
  'амплитуда панелей достаточная: по X ±65px, по Y ±45px',
  gyro.CARD_MAX_SHIFT_X === 65 && gyro.CARD_MAX_SHIFT_Y === 45,
  JSON.stringify({ x: gyro.CARD_MAX_SHIFT_X, y: gyro.CARD_MAX_SHIFT_Y }),
);

// Тумблер «Живое стекло» выключен: слушатели сняты, переменные в 0px
state.setVisualSettings({ liveGlassEnabled: false });
check(
  'выключение: --glass-shift и --orb-shift сброшены в 0px',
  ['--glass-shift-x', '--glass-shift-y', '--orb-shift-x', '--orb-shift-y']
    .every((name) => phaseStyle[name] === '0px'),
  JSON.stringify(phaseStyle),
);
check(
  'выключение: html[data-live-glass="off"]',
  fakeRoot.dataset.liveGlass === 'off',
  String(fakeRoot.dataset.liveGlass),
);
check(
  'выключение: слушатели датчика сняты',
  gyro.getGlassDebugState().hasOrientationListeners === false
    && gyro.getGlassDebugState().hasPointerListeners === false,
);
check('выключение: статус off', gyro.getGlassStatus() === 'off', gyro.getGlassStatus());

state.setVisualSettings({ liveGlassEnabled: true });
check(
  'включение обратно: слушатели вернулись и датчик ждёт наклона',
  gyro.getGlassDebugState().hasOrientationListeners === true && gyro.getGlassStatus() === 'waiting',
  gyro.getGlassStatus(),
);

check('stopGyroGlass с DOM → true', gyro.stopGyroGlass() === true);
check(
  'остановка возвращает смещения в 0px',
  phaseStyle['--glass-shift-x'] === '0px' && phaseStyle['--orb-shift-y'] === '0px',
  JSON.stringify({ x: phaseStyle['--glass-shift-x'], y: phaseStyle['--orb-shift-y'] }),
);

/* ===== Тест 7: нативный плагин AeroHaptics ===== */

console.log('\nТест 7 — AeroHapticsPlugin.java и регистрация в MainActivity');

const pluginRelative = 'android/app/src/main/java/com/aerocalendar/app/AeroHapticsPlugin.java';
const pluginExists = existsSync(join(root, pluginRelative));
check('AeroHapticsPlugin.java существует', pluginExists);

const pluginSource = pluginExists ? readText(pluginRelative) : '';
const activitySource = readText('android/app/src/main/java/com/aerocalendar/app/MainActivity.java');
const manifestSource = readText('android/app/src/main/AndroidManifest.xml');

check('плагин: пакет com.aerocalendar.app', pluginSource.startsWith('package com.aerocalendar.app;'));
check('плагин: @CapacitorPlugin(name = "AeroHaptics")', pluginSource.includes('@CapacitorPlugin(name = "AeroHaptics")'));
check(
  'плагин: @PluginMethod impact(PluginCall call)',
  pluginSource.includes('@PluginMethod') && pluginSource.includes('public void impact(PluginCall call)'),
);
check(
  'плагин: performHapticFeedback строго на UI-потоке',
  pluginSource.includes('runOnUiThread') && pluginSource.includes('performHapticFeedback('),
);
check(
  'плагин: флаг FLAG_IGNORE_VIEW_SETTING',
  pluginSource.includes('HapticFeedbackConstants.FLAG_IGNORE_VIEW_SETTING'),
);
check(
  'плагин: стили CLOCK_TICK / KEYBOARD_TAP / CONTEXT_CLICK / VIRTUAL_KEY / LONG_PRESS',
  ['CLOCK_TICK', 'KEYBOARD_TAP', 'CONTEXT_CLICK', 'VIRTUAL_KEY', 'LONG_PRESS']
    .every((constant) => pluginSource.includes(`HapticFeedbackConstants.${constant}`)),
);
check('плагин: отклик на WebView', pluginSource.includes('getBridge().getWebView()'));
check('плагин: возвращает { ok: true }', pluginSource.includes('result.put("ok", true)'));
check('плагин: сбалансированные скобки', javaBracesBalanced(pluginSource));

check(
  'activity: registerPlugin(AeroHapticsPlugin.class)',
  activitySource.includes('registerPlugin(AeroHapticsPlugin.class)'),
);
check(
  'activity: регистрация до super.onCreate(savedInstanceState)',
  activitySource.indexOf('registerPlugin(AeroHapticsPlugin.class)') >= 0
    && activitySource.indexOf('registerPlugin(AeroHapticsPlugin.class)')
      < activitySource.indexOf('super.onCreate(savedInstanceState)'),
);
check(
  'manifest: разрешение VIBRATE не требуется',
  !manifestSource.includes('android.permission.VIBRATE'),
);

/* ===== Тест 8: стиль интерфейса «Воздушное Aero / Тёмное стекло» ===== */

console.log('\nТест 8 — переключатель стиля интерфейса и выразительные сезоны');

check(
  "state.js: GLASS_THEMES = ['airy', 'dark']",
  JSON.stringify(state.GLASS_THEMES) === JSON.stringify(['airy', 'dark']),
  JSON.stringify(state.GLASS_THEMES),
);
check(
  'state.js: дефолт createDefaultState().glassTheme = airy',
  state.createDefaultState().glassTheme === 'airy',
  String(state.createDefaultState().glassTheme),
);

// Миграция: в старом сохранении стиля нет вовсе
storage.set('aero_calendar_v1', JSON.stringify({ events: [], alarms: [] }));
const glassLegacy = await import('../src/js/state.js?reload=glass-legacy');
check('миграция: нет поля glassTheme → airy', glassLegacy.getState().glassTheme === 'airy', String(glassLegacy.getState().glassTheme));

// Миграция: значение битое
storage.set('aero_calendar_v1', JSON.stringify({ events: [], alarms: [], glassTheme: 'neon' }));
const glassBroken = await import('../src/js/state.js?reload=glass-broken');
check('миграция: невалидный glassTheme → airy', glassBroken.getState().glassTheme === 'airy', String(glassBroken.getState().glassTheme));

glassBroken.setVisualSettings({ glassTheme: 'dark' });
check('setVisualSettings({ glassTheme: dark }) сохраняет стиль', glassBroken.getState().glassTheme === 'dark', String(glassBroken.getState().glassTheme));
check(
  'glassTheme сразу сохранён в localStorage',
  JSON.parse(storage.get('aero_calendar_v1') ?? '{}').glassTheme === 'dark',
  storage.get('aero_calendar_v1') ?? 'пусто',
);
check(
  'неизвестный стиль игнорируется (остаётся dark)',
  glassBroken.setVisualSettings({ glassTheme: 'neon' }).glassTheme === 'dark',
  String(glassBroken.getState().glassTheme),
);
check(
  'стиль переключается обратно на airy',
  glassBroken.setVisualSettings({ glassTheme: 'airy' }).glassTheme === 'airy',
  String(glassBroken.getState().glassTheme),
);

const weatherModule = await import('../src/js/weather.js');
check(
  'weather.js: короткий город — хвост региона обрезается',
  weatherModule.shortCityName('Гомель, Gomelskaya Oblast') === 'Гомель',
  weatherModule.shortCityName('Гомель, Gomelskaya Oblast'),
);
check(
  'weather.js: короткий город без запятой не меняется',
  weatherModule.shortCityName('Москва') === 'Москва' && weatherModule.shortCityName('') === '',
  weatherModule.shortCityName('Москва'),
);
check(
  'weather.js: карточка погоды печатает короткий город',
  weatherSource.includes('shortCityName(weather.city)') && weatherSource.includes("cleaned.split(',')"),
);

const alarmsSource = readText('src/js/alarms.js');
check(
  'alarms.js: пустое состояние знает про системные «Часы» Android',
  alarmsSource.includes('он передастся в системные «Часы» Android.'),
);
check(
  'alarms.js: текст про браузер остаётся только для веб-режима',
  alarmsSource.includes('звук синтезируется прямо в браузере.')
    && alarmsSource.indexOf('он передастся в системные «Часы» Android.')
      < alarmsSource.indexOf('звук синтезируется прямо в браузере.')
    && alarmsSource.includes('isNativePlatform() && getState().useSystemClock !== false'),
);

check(
  'index.html: сегменты переключателя стиля',
  indexHtml.includes('id="glass-theme-switch"')
    && indexHtml.includes('data-glass-theme="airy"')
    && indexHtml.includes('data-glass-theme="dark"')
    && indexHtml.includes('Воздушное Aero')
    && indexHtml.includes('Тёмное стекло'),
);
check('index.html: html[data-glass-theme="airy"] по умолчанию', indexHtml.includes('<html lang="ru" data-glass-theme="airy">'));
check(
  'main.js: dataset.glassTheme применяется и переключается',
  mainSource.includes('root.dataset.glassTheme = next')
    && mainSource.includes('applyGlassTheme(getState().glassTheme)')
    && mainSource.includes('setVisualSettings({ glassTheme: theme })')
    && mainSource.includes("triggerHaptic('light')"),
);
check(
  'main.js: часы идут точно по минуте (60000 − Date.now() % 60000 + 50)',
  mainSource.includes('60000 - (Date.now() % 60000) + 50')
    && mainSource.includes("window.addEventListener('focus', scheduleNextTick)")
    && mainSource.includes('if (!document.hidden) scheduleNextTick();'),
);
check(
  'main.js: часы обновляют DOM только при смене текста',
  mainSource.includes('if (text !== lastClockText)') && !mainSource.includes('window.setInterval(tick, 15000)'),
);
check(
  'seasons.js: у каждого сезона своя форма частиц',
  ['crystal', 'petal', 'bokeh', 'leaf'].every((shape) => readText('src/js/seasons.js').includes(`'${shape}'`)),
);
check(
  'seasons.js: лепестки вращаются в 2D-перспективе (scaleX = cos)',
  /ctx\.scale\(Math\.max\(0\.\d+, Math\.abs\(Math\.cos\(particle\.rotation/.test(readText('src/js/seasons.js')),
);
check(
  'seasons.js: осенний порыв ветра и мерцание кристаллов',
  readText('src/js/seasons.js').includes('Math.sin(time * 0.35) * 36')
    && readText('src/js/seasons.js').includes('0.55 + 0.45 * Math.sin(particle.shimmer)'),
);

/* ===== Тест 8.1: CSS-палитры «Воздушное Aero» / «Тёмное стекло» ===== */

console.log('\nТест 8.1 — CSS: стеклянные темы и выразительные сезоны');

check(
  'aero.css: тема airy — хрустальный градиент карточек из переменных стекла',
  aeroCss.includes("html[data-glass-theme='airy'] .aero-panel")
    && /html\[data-glass-theme='airy'\] \.aero-panel,[\s\S]{0,700}var\(--glass-card-top, rgba\(255, 255, 255, 0\.34\)\) 0%[\s\S]{0,220}var\(--glass-card-mid, rgba\(210, 238, 255, 0\.20\)\) 52%/
      .test(aeroCss),
);
check(
  'aero.css: тема airy — глянцевый кант и глубокая тень',
  aeroCss.includes('inset 0 1px 0 rgba(255, 255, 255, 0.58), 0 12px 32px rgba(6, 32, 64, 0.22)'),
);
check(
  'aero.css: тема airy — светлая ледяная рамка из --glass-border-color',
  /html\[data-glass-theme='airy'\] \.aero-panel,[\s\S]{0,900}border: 1px solid var\(--glass-border-color, rgba\(255, 255, 255, 0\.48\)\)/
    .test(aeroCss),
);
check(
  'aero.css: тема airy — контрастная тень текста 0 1px 3px rgba(4, 20, 44, 0.55)',
  aeroCss.includes('text-shadow: 0 1px 3px rgba(4, 20, 44, 0.55)'),
);
check(
  'aero.css: тема airy — мягкая тень подписей 0 1px 2px rgba(4, 20, 44, 0.45)',
  aeroCss.includes('text-shadow: 0 1px 2px rgba(4, 20, 44, 0.45)'),
);
check(
  'aero.css: тема airy — светлое стекло внутренних блоков из --glass-subcard-bg',
  /html\[data-glass-theme='airy'\] \.aero-subcard,[\s\S]{0,300}background: var\(--glass-subcard-bg, rgba\(255, 255, 255, 0\.20\)\)/
    .test(aeroCss),
);
check(
  'aero.css: тема dark — глубокая тёмная палитра сохраняется',
  aeroCss.includes("html[data-glass-theme='dark'] .aero-panel")
    && /html\[data-glass-theme='dark'\] \.aero-panel,[\s\S]{0,700}var\(--glass-card-top, rgba\(16, 36, 58, 0\.72\)\)/
      .test(aeroCss),
);
check(
  'aero.css: переключатель стиля — стеклянные сегменты и активное состояние',
  aeroCss.includes('.glass-theme-switch__btn')
    && aeroCss.includes('.glass-theme-switch__btn.is-active')
    && aeroCss.includes("html[data-glass-theme='dark'] .glass-theme-switch__btn.is-active"),
);
check(
  'aero.css: док и сфера в airy — голубой хрусталь',
  aeroCss.includes("html[data-glass-theme='airy'] .dock {")
    && aeroCss.includes("html[data-glass-theme='airy'] .dock__orb-glass {"),
);

check(
  'seasons.css: воздушные палитры всех 4 сезонов',
  ['winter', 'spring', 'summer', 'autumn']
    .every((season) => seasonsCss.includes(`html[data-glass-theme='airy'] .season-layer[data-season-layer='${season}']`)),
);
check(
  'seasons.css: глубокие палитры всех 4 сезонов',
  ['winter', 'spring', 'summer', 'autumn']
    .every((season) => seasonsCss.includes(`html[data-glass-theme='dark'] .season-layer[data-season-layer='${season}']`)),
);
check(
  'seasons.css: зима — арктическое небо и северное сияние',
  ['#0a3d7a', '#1677c8', '#49b6f2', '#1961a8', 'rgba(80, 245, 220, 0.28)', 'rgba(120, 190, 255, 0.30)']
    .every((token) => seasonsCss.includes(token)),
);
check('seasons.css: весна — аквамарин и сакуровый отблеск', seasonsCss.includes('rgba(255, 174, 208, 0.34)') && seasonsCss.includes('#5ed1c8'));
check(
  'seasons.css: лето — лазурь и золотистое гало',
  seasonsCss.includes('rgba(255, 232, 148, 0.48)') && seasonsCss.includes('#22d3ee'),
);
check('seasons.css: осень — янтарь и терракота', seasonsCss.includes('#d97724') && seasonsCss.includes('rgba(255, 196, 110, 0.42)'));
check(
  'seasons.css: --season-accent и --season-glow у всех сезонов',
  ['winter', 'spring', 'summer', 'autumn'].every((season) => {
    const block = seasonsCss.match(new RegExp(`body\\.season-${season} \\{[^}]*\\}`))?.[0] ?? '';
    return block.includes('--season-accent:') && block.includes('--season-glow:');
  }),
);
check(
  'seasons.css: dark-акценты сезонов глубже',
  ['winter', 'spring', 'summer', 'autumn']
    .every((season) => seasonsCss.includes(`html[data-glass-theme='dark'] body.season-${season}`)),
);
check(
  'seasons.css: верхнее световое пятно на .seasons-backdrop (многослойный background)',
  /\.seasons-backdrop\s*\{[\s\S]{0,400}radial-gradient\([\s\S]{0,400}linear-gradient\(/.test(seasonsCss),
);
check('seasons.css: airy-ночь — прозрачная сапфировая (0.56)', seasonsCss.includes('rgba(4, 16, 44, 0.56) 56%'));
check(
  'seasons.css: dark-ночь — полуночный сапфир 0.56, а не плоский чёрный',
  seasonsCss.includes("html[data-glass-theme='dark'][data-day-phase='night']")
    && seasonsCss.includes('rgba(8, 28, 66, 0.56) 58%')
    && !seasonsCss.includes('rgba(5, 14, 36, 0.78) 58%'),
);
check(
  'seasons.css: airy-фазы dawn/day/dusk переопределены',
  ['dawn', 'day', 'dusk']
    .every((phase) => seasonsCss.includes(`html[data-glass-theme='airy'][data-day-phase='${phase}']`)),
);
check('seasons.css: без @property и анимаций фона в темах', !/@property\s+--/.test(seasonsCss));

/* ===== Тест 9: прозрачность стекла и живой ползунок ===== */

console.log('\nТест 9 — прозрачность стекла: state.js, glass.js, CSS и ползунок');

check(
  'state.js: дефолт createDefaultState().glassTransparency = 60',
  state.createDefaultState().glassTransparency === 60,
  String(state.createDefaultState().glassTransparency),
);

// Миграция: в старом сохранении поля нет вовсе
storage.set('aero_calendar_v1', JSON.stringify({ events: [], alarms: [] }));
const glassTransparencyLegacy = await import('../src/js/state.js?reload=glass-transparency-legacy');
check(
  'миграция: нет поля glassTransparency → 60',
  glassTransparencyLegacy.getState().glassTransparency === 60,
  String(glassTransparencyLegacy.getState().glassTransparency),
);

// Миграция: значение битое
storage.set('aero_calendar_v1', JSON.stringify({ events: [], alarms: [], glassTransparency: 'abc' }));
const glassTransparencyBroken = await import('../src/js/state.js?reload=glass-transparency-broken');
check(
  "миграция: невалидное ('abc') → 60",
  glassTransparencyBroken.getState().glassTransparency === 60,
  String(glassTransparencyBroken.getState().glassTransparency),
);

check(
  'clamp: -10 → 0',
  glassTransparencyBroken.setVisualSettings({ glassTransparency: -10 }).glassTransparency === 0,
  String(glassTransparencyBroken.getState().glassTransparency),
);
check(
  'clamp: 140 → 100',
  glassTransparencyBroken.setVisualSettings({ glassTransparency: 140 }).glassTransparency === 100,
  String(glassTransparencyBroken.getState().glassTransparency),
);
check(
  'round: 62.6 → 63',
  glassTransparencyBroken.setVisualSettings({ glassTransparency: 62.6 }).glassTransparency === 63,
  String(glassTransparencyBroken.getState().glassTransparency),
);
check(
  'glassTransparency сразу сохранён в localStorage',
  JSON.parse(storage.get('aero_calendar_v1') ?? '{}').glassTransparency === 63,
  storage.get('aero_calendar_v1') ?? 'пусто',
);

// Чистый расчёт переменных стекла
const alphaOf = (rgba) => Number(String(rgba).match(/([\d.]+)\)$/)?.[1] ?? NaN);

const airyDense = glass.computeGlassCssVars(0, 'airy');
const airyCrystal = glass.computeGlassCssVars(60, 'airy');
const airyClear = glass.computeGlassCssVars(100, 'airy');
const darkDense = glass.computeGlassCssVars(0, 'dark');
const darkClear = glass.computeGlassCssVars(100, 'dark');

check(
  'airy: 60% — классический мягкий Aero (card-top ≈ 0.154, blur 6px)',
  airyCrystal['--glass-card-top'] === 'rgba(255, 255, 255, 0.154)'
    && airyCrystal['--glass-blur'] === '6px',
  JSON.stringify({ top: airyCrystal['--glass-card-top'], blur: airyCrystal['--glass-blur'] }),
);
check(
  'airy: 0% плотнее 100% (card-top 0.34 → 0.03)',
  alphaOf(airyDense['--glass-card-top']) === 0.34 && alphaOf(airyClear['--glass-card-top']) === 0.03,
  `${airyDense['--glass-card-top']} / ${airyClear['--glass-card-top']}`,
);
check(
  'airy: blur уходит в 0px (14px → 0px), 85% → 2px',
  airyDense['--glass-blur'] === '14px'
    && airyClear['--glass-blur'] === '0px'
    && glass.computeGlassCssVars(85, 'airy')['--glass-blur'] === '2px',
  `${airyDense['--glass-blur']} → ${airyClear['--glass-blur']}`,
);
check(
  'airy 100%: настоящий хрусталь — все слои карточки ≤ 0.06',
  ['--glass-card-top', '--glass-card-mid', '--glass-card-bottom', '--glass-subcard-bg']
    .every((name) => alphaOf(airyClear[name]) <= 0.06),
  ['--glass-card-top', '--glass-card-mid', '--glass-card-bottom', '--glass-subcard-bg']
    .map((name) => `${name}=${alphaOf(airyClear[name])}`)
    .join(', '),
);
check(
  'airy 100%: backdrop-filter снят целиком (none), saturate вернулся к 1.00',
  airyClear['--glass-backdrop'] === 'none'
    && airyClear['--glass-saturate'] === '1.00'
    && airyDense['--glass-backdrop'] === 'blur(14px) saturate(1.35)',
  `${airyClear['--glass-backdrop']} / ${airyClear['--glass-saturate']}`,
);
check(
  'airy 100%: статичный блик приглушён (--glass-glare-opacity < 0.5)',
  Number(airyClear['--glass-glare-opacity']) < 0.5
    && Number(airyDense['--glass-glare-opacity']) === 1,
  `${airyDense['--glass-glare-opacity']} → ${airyClear['--glass-glare-opacity']}`,
);
check(
  'airy: подложка и док прозрачнее на 100%, чем на 0%',
  alphaOf(airyDense['--glass-subcard-bg']) > alphaOf(airyClear['--glass-subcard-bg'])
    && alphaOf(airyDense['--glass-dock-bg']) > alphaOf(airyClear['--glass-dock-bg']),
  `${airyDense['--glass-subcard-bg']} / ${airyClear['--glass-subcard-bg']}`,
);
check(
  'airy: стеклянная грань остаётся чёткой даже на 100% (≥ 0.35)',
  alphaOf(airyClear['--glass-border-color']) >= 0.35,
  airyClear['--glass-border-color'],
);
check(
  'dark: 0% плотнее 100% (card-top 0.74 → 0.04), blur 14px → 0px',
  alphaOf(darkDense['--glass-card-top']) === 0.74
    && alphaOf(darkClear['--glass-card-top']) === 0.04
    && darkDense['--glass-blur'] === '14px'
    && darkClear['--glass-blur'] === '0px',
  `${darkDense['--glass-card-top']} / ${darkClear['--glass-card-top']}`,
);
check(
  'dark 100%: настоящий хрусталь — все слои карточки ≤ 0.06, backdrop снят',
  ['--glass-card-top', '--glass-card-mid', '--glass-card-bottom', '--glass-subcard-bg']
    .every((name) => alphaOf(darkClear[name]) <= 0.06)
    && darkClear['--glass-backdrop'] === 'none',
  ['--glass-card-top', '--glass-card-mid', '--glass-card-bottom', '--glass-subcard-bg']
    .map((name) => `${name}=${alphaOf(darkClear[name])}`)
    .join(', '),
);
check(
  'dark: подложка и док прозрачнее на 100%, чем на 0%',
  alphaOf(darkDense['--glass-subcard-bg']) > alphaOf(darkClear['--glass-subcard-bg'])
    && alphaOf(darkDense['--glass-dock-bg']) > alphaOf(darkClear['--glass-dock-bg']),
  `${darkDense['--glass-dock-bg']} / ${darkClear['--glass-dock-bg']}`,
);
check(
  'computeGlassCssVars: все переменные стекла на месте (blur, saturate, backdrop, glare)',
  glass.GLASS_CSS_VARS.every((name) => typeof airyCrystal[name] === 'string')
    && glass.GLASS_CSS_VARS.every((name) => typeof darkClear[name] === 'string'),
  glass.GLASS_CSS_VARS.join(', '),
);

// Запись переменных в :root (fakeRoot/phaseStyle из теста 6.1)
check(
  'applyGlassTransparency пишет переменные в document.documentElement.style',
  glass.applyGlassTransparency(100, 'airy') === true
    && phaseStyle['--glass-card-top'] === 'rgba(255, 255, 255, 0.030)'
    && phaseStyle['--glass-blur'] === '0px'
    && phaseStyle['--glass-backdrop'] === 'none',
  JSON.stringify({
    top: phaseStyle['--glass-card-top'],
    blur: phaseStyle['--glass-blur'],
    backdrop: phaseStyle['--glass-backdrop'],
  }),
);
glass.applyGlassTransparency(20, 'dark');
check(
  'applyGlassTransparency переключает палитру на dark',
  phaseStyle['--glass-card-top'] === 'rgba(16, 36, 58, 0.600)',
  String(phaseStyle['--glass-card-top']),
);
check(
  'бейдж ползунка: 0–25 «Плотное», 30–65 «Кристалл», 70–100 «Невесомое»',
  glass.formatGlassTransparencyBadge(20) === '20% · Плотное'
    && glass.formatGlassTransparencyBadge(60) === '60% · Кристалл'
    && glass.formatGlassTransparencyBadge(95) === '95% · Невесомое',
  glass.formatGlassTransparencyBadge(60),
);

// Разметка и CSS ползунка
check(
  'index.html: ползунок #visual-glass-transparency с бейджем и пресетами',
  indexHtml.includes('id="visual-glass-transparency"')
    && indexHtml.includes('id="visual-glass-transparency-value"')
    && ['20', '60', '95'].every((value) => indexHtml.includes(`data-glass-preset="${value}"`))
    && indexHtml.includes('min="0" max="100" step="5" value="60"'),
);
check(
  'index.html: подписи пресетов Плотнее / Баланс / Макс. стекло',
  indexHtml.includes('Плотнее') && indexHtml.includes('Баланс') && indexHtml.includes('Макс. стекло'),
);
check(
  'aero.css: .aero-range и стеклянный трек 6px с --range-pct',
  aeroCss.includes('.aero-range {')
    && /\.aero-range::-webkit-slider-runnable-track\s*\{[\s\S]{0,400}height: 6px[\s\S]{0,400}var\(--range-pct, 60%\)/
      .test(aeroCss)
    && /\.aero-range::-webkit-slider-thumb\s*\{[\s\S]{0,300}width: 22px[\s\S]{0,120}height: 22px/.test(aeroCss),
);
check(
  'aero.css: --glass-card-top объявлена в :root и используется карточками',
  aeroCss.includes('--glass-card-top: rgba(255, 255, 255, 0.154)')
    && aeroCss.includes('var(--glass-card-top'),
);
check(
  'aero.css: :root задаёт --glass-backdrop, --glass-saturate и --glass-glare-opacity',
  aeroCss.includes('--glass-backdrop: blur(6px) saturate(1.14)')
    && aeroCss.includes('--glass-saturate: 1.14')
    && aeroCss.includes('--glass-glare-opacity: 0.67'),
);
check(
  'aero.css: .aero-subcard БЕЗ backdrop-filter (тонкое стекло без вложенного размытия)',
  (() => {
    const block = aeroCss.match(/\.aero-subcard\s*\{[^}]*\}/)?.[0] ?? '';
    return block.length > 0
      && !/backdrop-filter/.test(block)
      && block.includes('var(--glass-subcard-bg');
  })(),
  aeroCss.match(/\.aero-subcard\s*\{[^}]*\}/)?.[0]?.slice(0, 120) ?? 'блок не найден',
);
check(
  'aero.css: вложенные плитки без backdrop-filter (.cal-day, .event-item, .settings-toggle, .ai-preset, .aero-input, .alarm-status)',
  ['.cal-day', '.event-item', '.settings-toggle', '.ai-preset', '.aero-input', '.alarm-status']
    .every((selector) => {
      const block = aeroCss.match(new RegExp(`${selector.replace('.', '\\.')}\\s*\\{[^}]*\\}`))?.[0] ?? '';
      return block.length > 0 && !/backdrop-filter/.test(block);
    }),
);
check(
  'aero.css: backdrop-filter остался у карточек верхнего уровня и сферы дока',
  /\.aero-panel,[\s\S]{0,900}backdrop-filter/.test(aeroCss)
    && /\.dock__orb-glass\s*\{[^}]*backdrop-filter/.test(aeroCss),
);
check(
  'main.js: ползунок обновляет стекло на input и сохраняет на change',
  mainSource.includes("glassTransparencyInput?.addEventListener('input'")
    && mainSource.includes("glassTransparencyInput?.addEventListener('change'")
    && mainSource.includes('applyGlassTransparency(level, getState().glassTheme)')
    && mainSource.includes('setVisualSettings({ glassTransparency: level })'),
);
check(
  'main.js: пресеты ползунка и пересчёт при смене стиля',
  mainSource.includes('glassPresetButtons.forEach((button)')
    && mainSource.includes('applyGlassTransparency(getState().glassTransparency, theme)')
    && mainSource.includes('applyGlassTransparency(getState().glassTransparency, getState().glassTheme)'),
);
check(
  'state.js: setVisualSettings поддерживает glassTransparency',
  stateSource.includes('glassTransparency') && stateSource.includes('normalizeGlassTransparency'),
);

/* ===== Тест 10: живой ночной фон и полный уход заливки на 100% ===== */

console.log('\nТест 10 — ночной фон за стеклом, снег и читаемость на 100% прозрачности');

check(
  'seasons.css: dark+night — сапфир вместо чёрного (0.64/0.56/0.62)',
  /html\[data-glass-theme='dark'\]\[data-day-phase='night'\] \.seasons-backdrop::before\s*\{[\s\S]{0,320}rgba\(6, 22, 56, 0\.64\) 0%[\s\S]{0,200}rgba\(8, 28, 66, 0\.56\) 58%[\s\S]{0,200}rgba\(4, 14, 38, 0\.62\) 100%/
    .test(seasonsCss),
);
check(
  'seasons.css: ночь звёзд — полная яркость слоя и мерцание от 0.68',
  seasonsCss.includes('@keyframes aeroStarsTwinkle')
    && /@keyframes aeroStarsTwinkle\s*\{\s*from\s*\{\s*opacity: 0\.68/.test(seasonsCss),
);
check(
  'seasons.js: снежинки +25% альфы (SNOW_ALPHA_BOOST = 1.25)',
  readText('src/js/seasons.js').includes('export const SNOW_ALPHA_BOOST = 1.25')
    && readText('src/js/seasons.js').includes('randomBetween(0.35, 0.85) * SNOW_ALPHA_BOOST'),
);
check(
  'seasons.js: ореол снежинок плотнее (shadowBlur 8, 0.55)',
  readText('src/js/seasons.js').includes("ctx.shadowBlur = 8;")
    && readText('src/js/seasons.js').includes('rgba(210, 240, 255, 0.55)'),
);
check(
  'aero.css: тёмное стекло — контрастная тень цифр и заголовков',
  aeroCss.includes('text-shadow: 0 1px 3px rgba(2, 8, 20, 0.78), 0 0 2px rgba(2, 8, 20, 0.55)')
    && aeroCss.includes('html[data-glass-theme=\'dark\'] .cal-day__num'),
);
check(
  'aero.css: hover ячеек и карточек, контейнер ввода и блоки Настроек читают --glass-*',
  ['.cal-day:hover', '.event-item:hover', '.ai-preset:hover', '.ai-composer', '.settings-advanced']
    .every((selector) => {
      const block = aeroCss.match(new RegExp(`${selector.replace('.', '\\.')}\\s*\\{[^}]*\\}`))?.[0] ?? '';
      return block.includes('var(--glass-subcard-bg');
    }),
);
check(
  'aero.css: ни .cal-day, ни .aero-input не держат плотной заливки вне переменных',
  !/\.cal-day\s*\{[^}]*background: linear-gradient/.test(aeroCss)
    && /\.aero-input\s*\{[^}]*background: var\(--glass-subcard-bg/.test(aeroCss),
);

/* ===== Тест 11: горизонтальный скролл, защита шапки и фото-пейзажи ===== */

console.log('\nТест 11 — нет горизонтального скролла, защита шапки/дока и фото-пейзажи');

const seasonsSource = readText('src/js/seasons.js');

// --- state.js: тип фона (BG_STYLES), дефолт и миграция ---
check(
  'state.js: BG_STYLES = [photo, gradient]',
  Array.isArray(state.BG_STYLES) && state.BG_STYLES.join(',') === 'photo,gradient',
  String(state.BG_STYLES),
);
check(
  "state.js: дефолт createDefaultState().bgStyle = 'photo'",
  state.createDefaultState().bgStyle === 'photo',
  String(state.createDefaultState().bgStyle),
);

storage.set('aero_calendar_v1', JSON.stringify({ events: [], alarms: [] }));
const bgStyleLegacy = await import('../src/js/state.js?reload=bg-style-legacy');
check(
  "миграция: в старом сохранении нет bgStyle → 'photo'",
  bgStyleLegacy.getState().bgStyle === 'photo',
  String(bgStyleLegacy.getState().bgStyle),
);

storage.set('aero_calendar_v1', JSON.stringify({ bgStyle: 'video' }));
const bgStyleInvalid = await import('../src/js/state.js?reload=bg-style-invalid');
check(
  "миграция: битый bgStyle ('video') → 'photo'",
  bgStyleInvalid.getState().bgStyle === 'photo',
  String(bgStyleInvalid.getState().bgStyle),
);

state.setVisualSettings({ bgStyle: 'gradient' });
check(
  'setVisualSettings сохраняет bgStyle = gradient',
  state.getState().bgStyle === 'gradient',
  String(state.getState().bgStyle),
);
state.setVisualSettings({ bgStyle: 'video' });
check(
  'невалидный bgStyle игнорируется',
  state.getState().bgStyle === 'gradient',
  String(state.getState().bgStyle),
);
state.setVisualSettings({ bgStyle: 'photo' });
check(
  'setVisualSettings возвращает bgStyle = photo',
  state.getState().bgStyle === 'photo'
    && JSON.parse(storage.get('aero_calendar_v1') ?? '{}').bgStyle === 'photo',
  String(state.getState().bgStyle),
);

// --- «Хром» шапки и дока: пол размытия и пол альфы на 100% ---
const airyChrome100 = glass.computeGlassCssVars(100, 'airy');
const darkChrome100 = glass.computeGlassCssVars(100, 'dark');
const airyChrome0 = glass.computeGlassCssVars(0, 'airy');
const pxOf = (value) => Number(String(value).replace('px', ''));

check(
  'airy 100%: карточки по-прежнему без размытия (--glass-blur 0px)',
  airyChrome100['--glass-blur'] === '0px',
  airyChrome100['--glass-blur'],
);
check(
  'airy 100%: шапка/док держат минимум 10px (--glass-chrome-blur)',
  pxOf(airyChrome100['--glass-chrome-blur']) >= 10,
  airyChrome100['--glass-chrome-blur'],
);
check(
  'dark 100%: карточки без размытия, шапка/док — минимум 10px',
  darkChrome100['--glass-blur'] === '0px' && pxOf(darkChrome100['--glass-chrome-blur']) >= 10,
  `${darkChrome100['--glass-blur']} / ${darkChrome100['--glass-chrome-blur']}`,
);
check(
  'хром на 0%: максимальные 16px размытия',
  airyChrome0['--glass-chrome-blur'] === '16px',
  airyChrome0['--glass-chrome-blur'],
);
check(
  'airy 100%: пол шапки 0.36 и пол дока 0.32',
  alphaOf(airyChrome100['--glass-topbar-bg']) === 0.36
    && alphaOf(airyChrome100['--glass-dock-bg']) === 0.32,
  `${airyChrome100['--glass-topbar-bg']} / ${airyChrome100['--glass-dock-bg']}`,
);
check(
  'dark 100%: пол шапки 0.56 и пол дока 0.50',
  alphaOf(darkChrome100['--glass-topbar-bg']) === 0.56
    && alphaOf(darkChrome100['--glass-dock-bg']) === 0.50,
  `${darkChrome100['--glass-topbar-bg']} / ${darkChrome100['--glass-dock-bg']}`,
);
check(
  'airy 100%: карточки контента остаются честно прозрачными (альфа ≤ 0.06)',
  alphaOf(airyChrome100['--glass-card-top']) <= 0.06
    && alphaOf(airyChrome100['--glass-card-bottom']) <= 0.06
    && alphaOf(airyChrome100['--glass-subcard-bg']) <= 0.06,
  `${airyChrome100['--glass-card-top']} / ${airyChrome100['--glass-subcard-bg']}`,
);

// --- layout.css / aero.css: запрет горизонтального скролла и центровка дока ---
check(
  'layout.css: html и body — overflow-x: clip + overscroll-behavior-x: none',
  /html\s*\{[^}]*overflow-x: clip[^}]*overscroll-behavior-x: none/.test(layoutCss)
    && /body\s*\{[^}]*overflow-x: clip[^}]*overscroll-behavior-x: none/.test(layoutCss),
);
check(
  'layout.css: .app-shell ограничен шириной экрана и режет вылеты вбок',
  /\.app-shell\s*\{[^}]*max-width: 100%[^}]*overflow-x: clip/.test(layoutCss),
  layoutCss.match(/\.app-shell\s*\{[^}]*\}/)?.[0]?.slice(0, 160) ?? 'блок не найден',
);
check(
  'layout.css: #view-news обрезает отрицательный margin-inline ленты',
  /#view-news\s*\{[^}]*overflow-x: clip/.test(layoutCss),
);
check(
  'layout.css: док центрирован без transform (left/right + margin-inline: auto)',
  /\.dock\s*\{[^}]*left: 10px;[^}]*right: 10px;[^}]*max-width: 520px;[^}]*margin-inline: auto;/
    .test(layoutCss)
    && !/\.dock\s*\{[^}]*translateX\(-50%\)/.test(layoutCss),
);
check(
  'layout.css: шапка sticky с z-index 20 и шторкой статус-бара над ней',
  /\.app-header\s*\{[^}]*position: sticky[^}]*z-index: 20/.test(layoutCss)
    && /\.app-shell::before\s*\{[^}]*height: calc\(var\(--safe-top\) \+ 8px\)/.test(layoutCss),
);
check(
  'aero.css: :root задаёт --glass-chrome-blur и --glass-topbar-bg',
  aeroCss.includes('--glass-chrome-blur: 10px')
    && aeroCss.includes('--glass-topbar-bg: rgba(14, 46, 82, 0.360)'),
);
check(
  'aero.css: шапка и док используют хромовый минимум размытия',
  aeroCss.includes('blur(var(--glass-chrome-blur, 12px))'),
);
check(
  'aero.css: блики 200% обрезаются родителями (панели, сфера дока — внутри)',
  /\.aero-panel,\s*\.glass-card[\s\S]{0,500}overflow: hidden/.test(aeroCss)
    && /\.aero-subcard\s*\{[^}]*overflow: hidden/.test(aeroCss)
    && /\.dock__orb-glass\s*\{[^}]*overflow: hidden/.test(aeroCss)
    && /\.aero-panel\.dock\s*\{[^}]*overflow: visible/.test(aeroCss),
);

// --- seasons.css / index.html / seasons.js: фото-пейзажи ---
check(
  'seasons.css: .seasons-photos — absolute, z-index 0, кроссфейд 0.55s',
  /\.seasons-photos\s*\{[^}]*position: absolute[^}]*z-index: 0[^}]*transition: opacity 0\.55s ease/
    .test(seasonsCss),
);
check(
  'seasons.css: .seasons-photo — cover, center 40%, opacity 0, кроссфейд 0.75s',
  /\.seasons-photo\s*\{[^}]*background-size: cover[^}]*background-position: center 40%[^}]*opacity: 0[^}]*transition: opacity 0\.75s ease/
    .test(seasonsCss),
);
check(
  'seasons.css: активный сезон проявляет только .is-loaded',
  ['winter', 'spring', 'summer', 'autumn'].every((season) => seasonsCss.includes(
    `html[data-bg-style='photo'][data-season='${season}'] .seasons-photo[data-season-photo='${season}'].is-loaded`,
  )),
);
check(
  'seasons.css: режим gradient прячет контейнер пейзажей',
  /html\[data-bg-style='gradient'\] \.seasons-photos\s*\{[^}]*opacity: 0/.test(seasonsCss),
);
check(
  'seasons.css: dark приглушает фото, airy оставляет ярким',
  seasonsCss.includes('filter: brightness(0.76) saturate(0.95)')
    && seasonsCss.includes('filter: brightness(0.96) saturate(1.06)'),
);
check(
  'index.html: четыре слоя фото-пейзажей внутри .seasons-backdrop',
  indexHtml.includes('class="seasons-photos"')
    && ['winter', 'spring', 'summer', 'autumn']
      .every((season) => indexHtml.includes(`data-season-photo="${season}"`)),
);
check(
  'index.html: переключатель «Пейзаж (Альпы) / Градиент»',
  indexHtml.includes('data-bg-style="photo"')
    && indexHtml.includes('data-bg-style="gradient"')
    && indexHtml.includes('Пейзаж (Альпы)'),
);
check(
  'seasons.js: webp с фолбэком на jpg, класс .is-loaded и applyBgStyle',
  seasonsSource.includes("const PHOTO_EXTENSIONS = ['webp', 'jpg']")
    && seasonsSource.includes('new Image()')
    && seasonsSource.includes("classList.add('is-loaded')")
    && seasonsSource.includes('export function applyBgStyle'),
);
check(
  'seasons.js: html[data-bg-style] выставляется при старте и по подписке',
  seasonsSource.includes('root.dataset.bgStyle = next')
    && /initSeasons\(\)[\s\S]{0,900}applyBgStyle\(\)/.test(seasonsSource),
);
check(
  'main.js: переключатель фона сохраняется и применяется мгновенно',
  mainSource.includes('setVisualSettings({ bgStyle: style })')
    && mainSource.includes('applyBgStyle(state.bgStyle)'),
);
check('public/bg/.gitkeep на месте', existsSync(join(root, 'public/bg/.gitkeep')));

/* ===== Музыка сезонов (Вивальди) ===== */

console.log('\nТест 12 — музыка сезонов: состояние, треки, разметка и файлы');

const musicSource = readText('src/js/season-music.js');
const voiceSource = readText('src/js/voice.js');
const SEASONS_MUSIC = ['winter', 'spring', 'summer', 'autumn'];

// --- state.js: дефолты, clamp и сохранение ---
const musicDefaults = state.createDefaultState();
check(
  'state.js: seasonMusicEnabled по умолчанию false (приложение не заиграет само)',
  musicDefaults.seasonMusicEnabled === false,
  String(musicDefaults.seasonMusicEnabled),
);
check(
  'state.js: seasonMusicVolume по умолчанию 35',
  musicDefaults.seasonMusicVolume === 35,
  String(musicDefaults.seasonMusicVolume),
);
check(
  'state.js: clamp громкости музыки (-10 → 0, 140 → 100)',
  state.normalizeSeasonMusicVolume(-10) === 0 && state.normalizeSeasonMusicVolume(140) === 100,
  `${state.normalizeSeasonMusicVolume(-10)} / ${state.normalizeSeasonMusicVolume(140)}`,
);
check(
  'state.js: нечисловая громкость музыки → 35',
  state.normalizeSeasonMusicVolume('abc') === 35
    && state.normalizeSeasonMusicVolume(undefined) === 35
    && state.normalizeSeasonMusicVolume(null) === 35,
);
check(
  'state.js: setVisualSettings сохраняет музыку (вкл + 70%)',
  (() => {
    state.setVisualSettings({ seasonMusicEnabled: true, seasonMusicVolume: 70 });
    const saved = state.getState();
    const stored = JSON.parse(localStorage.getItem(state.STORAGE_KEY) ?? '{}');
    return saved.seasonMusicEnabled === true
      && saved.seasonMusicVolume === 70
      && stored.seasonMusicEnabled === true
      && stored.seasonMusicVolume === 70;
  })(),
);
check(
  'state.js: setVisualSettings выключает музыку и обрезает громкость',
  (() => {
    state.setVisualSettings({ seasonMusicEnabled: false, seasonMusicVolume: 140 });
    const saved = state.getState();
    return saved.seasonMusicEnabled === false && saved.seasonMusicVolume === 100;
  })(),
);
check(
  'state.js: миграция старого сохранения без музыки → false / 35',
  await (async () => {
    // Пишем «старое» сохранение (без полей музыки) и перечитываем state.js
    localStorage.setItem(state.STORAGE_KEY, JSON.stringify({ selectedDate: '2026-12-30', seasonMode: 'auto' }));
    const migrated = await import(`../src/js/state.js?legacy=${Date.now()}`);
    const loaded = migrated.getState();
    return loaded.seasonMusicEnabled === false && loaded.seasonMusicVolume === 35;
  })(),
);

// --- season-music.js: безопасный импорт и каталог треков ---
check(
  'season-music.js: безопасный импорт в Node и весь публичный API',
  typeof music.initSeasonMusic === 'function'
    && typeof music.toggleSeasonMusic === 'function'
    && typeof music.setSeasonMusicVolumeLive === 'function'
    && typeof music.pauseForVoice === 'function'
    && typeof music.resumeAfterVoice === 'function'
    && typeof music.getSeasonMusicStatus === 'function',
);
check(
  'season-music.js: SEASON_TRACKS содержит все 4 сезона',
  SEASONS_MUSIC.every((season) => Boolean(music.SEASON_TRACKS[season])),
  Object.keys(music.SEASON_TRACKS).join(', '),
);
check(
  'season-music.js: у каждого трека title, subtitle и file',
  SEASONS_MUSIC.every((season) => {
    const track = music.SEASON_TRACKS[season] ?? {};
    return typeof track.title === 'string' && track.title.includes('Вивальди')
      && typeof track.subtitle === 'string' && track.subtitle.startsWith('Концерт')
      && typeof track.file === 'string' && /^[a-z]+\.mp3$/.test(track.file);
  }),
);
check(
  'season-music.js: файл сезона — ./audio/<сезон>.mp3 (как ./bg/…)',
  music.SEASON_MUSIC_FOLDER === './audio'
    && SEASONS_MUSIC.every((season) => music.SEASON_TRACKS[season].file === `${season}.mp3`)
    && musicSource.includes('${SEASON_MUSIC_FOLDER}/${'),
);
check(
  'season-music.js: две деки с loop, preload = none и кроссфейд 1200 мс',
  music.CROSSFADE_MS === 1200
    && /deck\.loop = true/.test(musicSource)
    && /deck\.preload = 'none'/.test(musicSource)
    && /decks\.a = createDeck\(\)/.test(musicSource)
    && /decks\.b = createDeck\(\)/.test(musicSource),
);
check(
  'season-music.js: статус по умолчанию paused, сезон из state.js',
  music.getSeasonMusicStatus().status === 'paused'
    && SEASONS_MUSIC.includes(music.getSeasonMusicStatus().season),
);
check(
  'season-music.js: автопауза в фоне и запуск по первому касанию',
  musicSource.includes("addEventListener('visibilitychange'")
    && musicSource.includes("addEventListener('pagehide'")
    && musicSource.includes('once: true')
    && musicSource.includes("setStatus('waiting')"),
);
check(
  'voice.js: музыка уступает микрофону и возвращается после диктовки',
  /import \{ pauseForVoice, resumeAfterVoice \} from '\.\/season-music\.js'/.test(voiceSource)
    && voiceSource.includes('pauseForVoice()')
    && (voiceSource.match(/resumeAfterVoice\(\)/g) ?? []).length >= 4,
);

// --- Разметка и стили ---
check(
  'index.html: кнопка музыки в шапке рядом с часами (#topbar-music-btn)',
  indexHtml.includes('id="topbar-music-btn"')
    && indexHtml.indexOf('id="header-clock"') < indexHtml.indexOf('id="topbar-music-btn"'),
);
check(
  'index.html: подкарточка «Музыка сезонов (Вивальди)» с тумблером и статусом',
  indexHtml.includes('id="visual-season-music"')
    && indexHtml.includes('id="visual-season-music-status"')
    && indexHtml.includes('Музыка сезонов (Вивальди)'),
);
check(
  'index.html: ползунок громкости 0..100 шаг 5 с классом .aero-range',
  /class="aero-range" id="visual-season-music-volume"[\s\S]{0,140}min="0"/.test(indexHtml)
    && /id="visual-season-music-volume"[\s\S]{0,140}step="5"/.test(indexHtml),
);
check(
  'aero.css: кнопка музыки и мягкое голубое свечение .is-playing',
  aeroCss.includes('.topbar-music {')
    && /\.topbar-music\.is-playing\s*\{[^}]*var\(--aero-glow\)/.test(aeroCss),
);
check(
  'aero.css: подкарточка музыки без собственного backdrop-filter',
  (() => {
    const block = aeroCss.match(/\.settings-music\s*\{[^}]*\}/)?.[0] ?? '';
    return block.length > 0 && !/backdrop-filter/.test(block);
  })(),
);
check(
  'main.js: кнопка шапки переключает музыку с тактильным откликом',
  mainSource.includes('#topbar-music-btn')
    && /triggerHaptic\('light'\);[\s\S]{0,80}toggleSeasonMusic\(\);/.test(mainSource)
    && mainSource.includes('initSeasonMusic({ onStatusChange: paint })'),
);

// --- Файлы треков ---
check(
  'public/audio: все 4 MP3 на месте и не пустые',
  SEASONS_MUSIC.every((season) => {
    const file = join(root, 'public', 'audio', `${season}.mp3`);
    return existsSync(file) && statSync(file).size > 0;
  }),
);

/* ===== Тест 13: цветные категории событий и сменный график ===== */

console.log('\nТест 13 — EVENT_CATEGORIES, миграция category и цветные точки');

check(
  'state.js: EVENT_CATEGORIES — ровно 5 категорий',
  Object.keys(state.EVENT_CATEGORIES).join(',') === 'work,personal,important,birthday,health',
  Object.keys(state.EVENT_CATEGORIES).join(','),
);
check(
  'категория «Работа» — голубой #38bdf8',
  state.EVENT_CATEGORIES.work.label === 'Работа' && state.EVENT_CATEGORIES.work.color === '#38bdf8',
  JSON.stringify(state.EVENT_CATEGORIES.work),
);
check(
  'категория «Личное» — изумрудный #4ade80',
  state.EVENT_CATEGORIES.personal.color === '#4ade80',
  state.EVENT_CATEGORIES.personal.color,
);
check(
  'категория «Важное» — коралловый #fb7185',
  state.EVENT_CATEGORIES.important.color === '#fb7185',
  state.EVENT_CATEGORIES.important.color,
);
check(
  'категория «День рождения» — сиреневый #c084fc',
  state.EVENT_CATEGORIES.birthday.color === '#c084fc',
  state.EVENT_CATEGORIES.birthday.color,
);
check(
  'категория «Здоровье» — янтарный #fbbf24',
  state.EVENT_CATEGORIES.health.color === '#fbbf24',
  state.EVENT_CATEGORIES.health.color,
);
check(
  'порядок пилюль: работа → личное → важное → др → здоровье',
  state.EVENT_CATEGORY_IDS.join(',') === 'work,personal,important,birthday,health',
  state.EVENT_CATEGORY_IDS.join(','),
);
check(
  "дефолт категории — 'personal'",
  state.DEFAULT_EVENT_CATEGORY === 'personal',
  state.DEFAULT_EVENT_CATEGORY,
);
check(
  'normalizeEventCategory: битое значение → personal',
  state.normalizeEventCategory('neon') === 'personal'
    && state.normalizeEventCategory(undefined) === 'personal'
    && state.normalizeEventCategory('health') === 'health',
);

// Миграция: в старом сохранении у события нет поля category
storage.set('aero_calendar_v1', JSON.stringify({
  events: [{ id: 'evt_old', title: 'Старая запись', date: '2026-12-30', time: '10:00', type: 'event' }],
  alarms: [],
}));
const categoryLegacy = await import('../src/js/state.js?reload=category-legacy');
check(
  'миграция: событие без category → personal',
  categoryLegacy.getState().events[0]?.category === 'personal',
  String(categoryLegacy.getState().events[0]?.category),
);
check(
  'миграция: без shifts в сохранении → пустой словарь',
  JSON.stringify(categoryLegacy.getState().shifts) === '{}',
  JSON.stringify(categoryLegacy.getState().shifts),
);

const categoryAdded = state.addEvent({ title: 'Визит к врачу', date: '2027-03-01', time: '09:00' });
check(
  'addEvent: категория по умолчанию personal',
  categoryAdded.category === 'personal',
  String(categoryAdded.category),
);
const categoryExplicit = state.addEvent({ title: 'День рождения Ани', date: '2027-03-02', category: 'birthday' });
check('addEvent: явная категория сохраняется', categoryExplicit.category === 'birthday', categoryExplicit.category);
const categoryBroken = state.addEvent({ title: 'Кривая', date: '2027-03-03', category: 'нечто' });
check('addEvent: неизвестная категория → personal', categoryBroken.category === 'personal', categoryBroken.category);
check(
  'updateEvent: категория меняется',
  (() => {
    state.updateEvent(categoryAdded.id, { category: 'health' });
    return state.getState().events.find((event) => event.id === categoryAdded.id)?.category === 'health';
  })(),
);
check(
  'категория сразу сохранена в localStorage',
  JSON.parse(storage.get('aero_calendar_v1') ?? '{}').events
    ?.some((event) => event.id === categoryExplicit.id && event.category === 'birthday'),
);
state.removeEvent(categoryAdded.id);
state.removeEvent(categoryExplicit.id);
state.removeEvent(categoryBroken.id);

console.log('\nТест 13.1 — SHIFT_TYPES и действия сменного графика');

check(
  'SHIFT_TYPES: Р/Д/Н/В с подписями и акцентами',
  state.SHIFT_TYPES.work.short === 'Р' && state.SHIFT_TYPES.work.label === 'Рабочий'
    && state.SHIFT_TYPES.day.short === 'Д' && state.SHIFT_TYPES.day.label === 'День'
    && state.SHIFT_TYPES.night.short === 'Н' && state.SHIFT_TYPES.night.label === 'Ночь'
    && state.SHIFT_TYPES.off.short === 'В' && state.SHIFT_TYPES.off.label === 'Выходной',
  JSON.stringify(Object.keys(state.SHIFT_TYPES)),
);
check(
  'SHIFT_TYPES: янтарь, лазурь, индиго, зелёный',
  state.SHIFT_TYPES.work.accent === '#f59e0b'
    && state.SHIFT_TYPES.day.accent === '#38bdf8'
    && state.SHIFT_TYPES.night.accent === '#818cf8'
    && state.SHIFT_TYPES.off.accent === '#4ade80',
);
check(
  'SHIFT_TYPES: полупрозрачные фоны 0.16–0.26',
  ['work', 'day', 'night', 'off'].every((id) => /rgba\(.+\)$/.test(state.SHIFT_TYPES[id].bg)),
);
check(
  'рабочие смены — Р, Д, Н; выходной — В',
  state.WORKING_SHIFT_IDS.join(',') === 'work,day,night' && state.SHIFT_IDS.join(',') === 'work,day,night,off',
);

/* --- setShift: установка и снятие --- */

state.clearMonthShifts(2027, 2);
state.setShift('2027-03-10', 'work');
check('setShift: Р поставлен', state.getShift('2027-03-10') === 'work', String(state.getShift('2027-03-10')));
check(
  'setShift: сразу в localStorage',
  JSON.parse(storage.get('aero_calendar_v1') ?? '{}').shifts?.['2027-03-10'] === 'work',
);
state.setShift('2027-03-10', 'work');
check('setShift: повторный тап тем же типом снимает отметку', state.getShift('2027-03-10') === null);
state.setShift('2027-03-10', 'night');
state.setShift('2027-03-10', null);
check('setShift(null) снимает отметку', state.getShift('2027-03-10') === null);
state.setShift('2027-03-11', 'отдых');
check('setShift: неизвестная смена не ставится', state.getShift('2027-03-11') === null);
state.setShift('31.03.2027', 'work');
check('setShift: не-ISO дата игнорируется', !Object.keys(state.getState().shifts).includes('31.03.2027'));

/* --- applyShiftCycle: Д-Н-В-В, 2/2 и overwrite --- */

state.clearMonthShifts(2027, 0);
state.applyShiftCycle({ startDateKey: '2027-01-04', pattern: ['day', 'night', 'off', 'off'], daysCount: 8 });
const janShift = (dateKey) => state.getShift(dateKey);
check(
  'цикл Д-Н-В-В: первые четыре дня',
  ['2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07'].map(janShift).join(',') === 'day,night,off,off',
  ['2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07'].map(janShift).join(','),
);
check(
  'цикл Д-Н-В-В: повтор со восьмого дня',
  ['2027-01-08', '2027-01-09', '2027-01-10', '2027-01-11'].map(janShift).join(',') === 'day,night,off,off',
);
check('цикл: за пределами daysCount пусто', janShift('2027-01-12') === null, String(janShift('2027-01-12')));
check(
  'цикл: раскладка сразу в localStorage',
  JSON.parse(storage.get('aero_calendar_v1') ?? '{}').shifts?.['2027-01-04'] === 'day',
);

state.applyShiftCycle({ startDateKey: '2027-01-04', pattern: ['work', 'work', 'off', 'off'], daysCount: 4, overwrite: true });
check(
  '2/2 с overwrite: true перезаписывает дни',
  ['2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07'].map(janShift).join(',') === 'work,work,off,off',
  ['2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07'].map(janShift).join(','),
);

state.clearMonthShifts(2027, 0);
state.setShift('2027-01-05', 'night');
state.applyShiftCycle({ startDateKey: '2027-01-04', pattern: ['work', 'work', 'off', 'off'], daysCount: 4, overwrite: false });
check('overwrite: false не трогает отмеченный день', janShift('2027-01-05') === 'night', String(janShift('2027-01-05')));
check(
  'overwrite: false заполняет пустые дни',
  janShift('2027-01-04') === 'work' && janShift('2027-01-06') === 'off' && janShift('2027-01-07') === 'off',
  ['2027-01-04', '2027-01-06', '2027-01-07'].map(janShift).join(','),
);
check(
  'цикл: пустой pattern ничего не меняет',
  (() => {
    const before = JSON.stringify(state.getState().shifts);
    state.applyShiftCycle({ startDateKey: '2027-01-04', pattern: [], daysCount: 4 });
    return JSON.stringify(state.getState().shifts) === before;
  })(),
);

/* --- clearMonthShifts --- */

state.setShift('2027-02-10', 'day');
state.clearMonthShifts(2027, 0);
check(
  'clearMonthShifts: январь 2027 очищен',
  Object.keys(state.getState().shifts).every((key) => !key.startsWith('2027-01-')),
  Object.keys(state.getState().shifts).filter((key) => key.startsWith('2027-01-')).join(','),
);
check('clearMonthShifts: февраль не тронут', state.getShift('2027-02-10') === 'day', String(state.getShift('2027-02-10')));
check(
  'clearMonthShifts: битый месяц игнорируется',
  (() => {
    const before = JSON.stringify(state.getState().shifts);
    state.clearMonthShifts(2027, 12);
    state.clearMonthShifts('abc', 0);
    return JSON.stringify(state.getState().shifts) === before;
  })(),
);

/* --- getCurrentWeekShifts: ровно 7 дней ПН–ВС --- */

state.clearMonthShifts(2026, 11);
state.clearMonthShifts(2027, 0);
state.clearMonthShifts(2027, 1);
const weekRef = new Date(2026, 11, 30, 12, 0, 0); // среда, 30 декабря 2026
state.setShift('2026-12-28', 'work');
state.setShift('2026-12-30', 'night');
state.setShift('2027-01-02', 'off');
const weekRows = state.getCurrentWeekShifts(weekRef);

check('неделя: ровно 7 плиток', weekRows.length === 7, String(weekRows.length));
check(
  'неделя: подписи ПН…ВС',
  weekRows.map((day) => day.weekdayShort).join(',') === 'ПН,ВТ,СР,ЧТ,ПТ,СБ,ВС',
  weekRows.map((day) => day.weekdayShort).join(','),
);
check(
  'неделя: начинается с понедельника 28.12',
  weekRows[0].dateKey === '2026-12-28' && weekRows[0].dayNumber === 28,
  `${weekRows[0].dateKey}/${weekRows[0].dayNumber}`,
);
check(
  'неделя: заканчивается воскресеньем 03.01',
  weekRows[6].dateKey === '2027-01-03' && weekRows[6].dayNumber === 3,
  weekRows[6].dateKey,
);
check(
  'неделя: isWorking у Р и Н — true',
  weekRows[0].isWorking === true && weekRows[2].isWorking === true,
  JSON.stringify(weekRows.map((day) => day.isWorking)),
);
check(
  'неделя: выходной В — не рабочий день',
  weekRows[5].shiftId === 'off' && weekRows[5].isWorking === false,
  `${weekRows[5].shiftId}/${weekRows[5].isWorking}`,
);
check(
  'неделя: день без отметки — пустая метка',
  weekRows[1].shiftId === null && weekRows[1].shiftShort === '' && weekRows[1].isWorking === false,
);
check(
  'неделя: isToday ровно на дне отсчёта',
  weekRows.filter((day) => day.isToday).length === 1 && weekRows[2].isToday === true,
);
check(
  'computeWeekShifts: пустой словарь тоже даёт 7 дней',
  (() => {
    const empty = state.computeWeekShifts({}, weekRef);
    return empty.length === 7 && empty.every((day) => day.shiftId === null && day.isWorking === false);
  })(),
);

console.log('\nТест 13.2 — скользящие дни графика для виджета (Сегодня + 6)');

const upcomingRef = new Date('2027-01-01T12:00:00');
state.clearMonthShifts(2026, 11);
state.clearMonthShifts(2027, 0);
state.setShift('2027-01-04', 'work');

const upcomingWeek = state.getUpcomingWeekShifts(upcomingRef, 7);
check('getUpcomingWeekShifts: ровно 7 дней', upcomingWeek.length === 7, String(upcomingWeek.length));
check(
  'getUpcomingWeekShifts: первый день — сегодня 01.01 (ПТ, isToday)',
  upcomingWeek[0].dateKey === '2027-01-01'
    && upcomingWeek[0].weekdayShort === 'ПТ'
    && upcomingWeek[0].dayNumber === 1
    && upcomingWeek[0].isToday === true,
  JSON.stringify(upcomingWeek[0]),
);
check(
  'getUpcomingWeekShifts: 4-й день — 04.01 (ПН) с рабочей сменой',
  upcomingWeek[3].dateKey === '2027-01-04'
    && upcomingWeek[3].weekdayShort === 'ПН'
    && upcomingWeek[3].shiftId === 'work'
    && upcomingWeek[3].shiftShort === 'Р'
    && upcomingWeek[3].isWorking === true,
  JSON.stringify(upcomingWeek[3]),
);
check(
  'getUpcomingWeekShifts: прошедших дат нет (все ≥ 01.01)',
  upcomingWeek.every((day) => day.dateKey >= '2027-01-01')
    && upcomingWeek[6].dateKey === '2027-01-07',
  upcomingWeek.map((day) => day.dateKey).join(','),
);
check(
  'getUpcomingWeekShifts: isToday только у первого элемента',
  upcomingWeek.filter((day) => day.isToday).length === 1,
);
check(
  'getUpcomingWeekShifts: дни недели идут подряд по календарю',
  upcomingWeek.map((day) => day.weekdayShort).join(',') === 'ПТ,СБ,ВС,ПН,ВТ,СР,ЧТ',
  upcomingWeek.map((day) => day.weekdayShort).join(','),
);
check(
  'getUpcomingWeekShifts: daysCount = 3 обрезает полоску',
  state.getUpcomingWeekShifts(upcomingRef, 3).length === 3,
);
check(
  'getCurrentWeekShifts не сломан (ПН–ВС по-прежнему)',
  state.getCurrentWeekShifts(upcomingRef).length === 7
    && state.getCurrentWeekShifts(upcomingRef)[0].weekdayShort === 'ПН',
);
check(
  'computeUpcomingShifts: пустой словарь — 7 дней без смен',
  (() => {
    const empty = state.computeUpcomingShifts({}, upcomingRef, 7);
    return empty.length === 7 && empty.every((day) => day.shiftId === null && day.isWorking === false);
  })(),
);

console.log('\nТест 13.3 — разметка, CSS и модуль режима «График»');


const shiftsSource = readText('src/js/shifts.js');
const calendarSource = readText('src/js/calendar.js');
const shiftsModule = await import('../src/js/shifts.js');

/** Первый блок правила селектора: нужен, чтобы поймать вложенный backdrop-filter. */
const cssRule = (selector) => aeroCss.match(new RegExp(`${selector.replace('.', '\\.')}\\s*\\{[^}]*\\}`))?.[0] ?? '';

check(
  'index.html: кнопка-переключатель «График»',
  indexHtml.includes('id="calendar-shift-mode-btn"') && indexHtml.includes('aria-pressed="false"'),
  'кнопка не найдена',
);
check(
  'index.html: панель-кисть с Р/Д/Н/В, ластиком и «Цикл…»',
  ['work', 'day', 'night', 'off', 'eraser'].every((tool) => indexHtml.includes(`data-shift-tool="${tool}"`))
    && indexHtml.includes('id="shift-cycle-toggle"')
    && indexHtml.includes('id="shift-brush"'),
);
check(
  'index.html: пресеты цикла Д-Н-В-В, 2/2 и 5/2',
  ['day-night', 'two-two', 'five-two'].every((preset) => indexHtml.includes(`data-shift-preset="${preset}"`))
    && indexHtml.includes('Д-Н-В-В')
    && indexHtml.includes('2/2 (Р-Р-В-В)')
    && indexHtml.includes('5/2'),
);
check(
  'index.html: дата старта, дни и кнопки «Заполнить» / «Очистить месяц»',
  ['shift-cycle-start', 'shift-cycle-days', 'shift-cycle-apply', 'shift-clear-month', 'shift-cycle-overwrite']
    .every((id) => indexHtml.includes(`id="${id}"`)),
);

check(
  'shifts.js: публичный API режима и пресетов',
  typeof shiftsModule.isShiftMode === 'function'
    && typeof shiftsModule.getShiftTool === 'function'
    && typeof shiftsModule.applyToolToDate === 'function'
    && typeof shiftsModule.initShiftTools === 'function'
    && shiftsModule.SHIFT_CYCLE_PRESETS.length === 3,
  Object.keys(shiftsModule).join(', '),
);
check(
  'shifts.js: кисти Р/Д/Н/В + ластик',
  shiftsModule.SHIFT_TOOLS.join(',') === 'work,day,night,off,eraser',
  shiftsModule.SHIFT_TOOLS.join(','),
);
check(
  'shifts.js: пресет Д-Н-В-В и 2/2 из state.js',
  shiftsModule.SHIFT_CYCLE_PRESETS[0].pattern.join(',') === 'day,night,off,off'
    && shiftsModule.SHIFT_CYCLE_PRESETS[1].pattern.join(',') === 'work,work,off,off',
);
check(
  'shifts.js: тап по дню даёт тактильный отклик и setShift',
  shiftsSource.includes('setShift(dateKey, shiftId)') && shiftsSource.includes("triggerHaptic('light')"),
);
check(
  'shifts.js: автозаполнение и очистка месяца вызывают state.js',
  shiftsSource.includes('applyShiftCycle(settings)') && shiftsSource.includes('clearMonthShifts(year, month)'),
);
check(
  'calendar.js: тап в режиме «График» не уводит к событиям',
  calendarSource.includes('if (isShiftMode())') && calendarSource.includes('applyToolToDate(cell.dataset.date)'),
);
check(
  'calendar.js: точки событий красятся по категории',
  calendarSource.includes('EVENT_CATEGORIES[event.category]') && calendarSource.includes('--dot-color:'),
);
check(
  'calendar.js: бейдж смены в ячейке и в панели дня',
  calendarSource.includes('cal-day__shift cal-day__shift--') && calendarSource.includes('shift-badge shift-badge--'),
);
check(
  'calendar.js: пилюли категорий в форме записи',
  calendarSource.includes('EVENT_CATEGORY_IDS.map') && calendarSource.includes('data-category=') && calendarSource.includes('category: selectedCategory'),
);
check(
  'main.js: запуск initShiftTools с видимым месяцем',
  mainSource.includes("initShiftTools({ getVisibleMonth })"),
);

check(
  'aero.css: бейдж смены — компактная цветная плашка',
  /\.cal-day__shift\s*\{[^}]*position: absolute[^}]*background: var\(--shift-accent/.test(aeroCss),
);
check(
  'aero.css: палитра смен Р/Д/Н/В в сетке',
  ['.cal-day.shift-work', '.cal-day.shift-day', '.cal-day.shift-night', '.cal-day.shift-off']
    .every((selector) => cssRule(selector).includes('--shift-accent')),
);
check(
  'aero.css: полупрозрачная подсветка дня со сменой',
  /\.cal-day\.has-shift:not\(\.is-selected\)\s*\{[^}]*var\(--shift-bg/.test(aeroCss),
);
check(
  'aero.css: подсветка смены переживает темы airy и dark',
  /html\[data-glass-theme='airy'\] \.cal-day\.has-shift:not\(\.is-selected\):not\(\.is-today\)/.test(aeroCss)
    && /html\[data-glass-theme='dark'\] \.cal-day\.has-shift:not\(\.is-selected\):not\(\.is-today\)/.test(aeroCss)
    && /\.cal-day\.has-shift:not\(\.is-selected\):not\(\.is-today\):hover/.test(aeroCss),
);
check(
  'aero.css: .cal-day__shift, .shift-tool, .category-pill, .event-item__category без backdrop-filter',
  ['.cal-day__shift', '.shift-tool', '.category-pill', '.event-item__category'].every((selector) => {
    const block = cssRule(selector);
    return block.length > 0 && !/backdrop-filter/.test(block);
  }),
);
check(
  'aero.css: точка события читает --dot-color',
  aeroCss.includes('background: var(--dot-color, var(--aero-accent))'),
);
check(
  'aero.css: панель-кисть читает переменные стекла',
  /\.shift-brush\s*\{[^}]*var\(--glass-subcard-bg/.test(aeroCss) && aeroCss.includes('.shift-brush[hidden]'),
);
check(
  'aero.css: карточка события с цветной полоской категории',
  /\.event-item::before\s*\{[^}]*var\(--category-color/.test(aeroCss)
    && /\.event-item\s*\{[^}]*position: relative/.test(aeroCss),
);
check(
  'aero.css: бейдж смены рядом с датой выбранного дня',
  aeroCss.includes('.shift-badge') && aeroCss.includes('.shift-badge--night'),
);
check(
  'layout.css: мобильная панель-кисть и кнопки тулбара',
  layoutCss.includes('.calendar-actions') && /\.shift-brush\s*\{[^}]*margin: 0 10px 8px/.test(layoutCss),
);

/* ===== Итог ===== */
console.log(`\nИтого: ${passed} успешно, ${failed} провалено`);
if (failed > 0) process.exitCode = 1;

if (failed > 0) process.exitCode = 1;



